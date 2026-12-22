const user = encodeURIComponent(process.env.LISTENBRAINZ_USER || "kapsiv");
const userUrl = `https://api.listenbrainz.org/1/user/${user}`;
const cacheDurationMs = 15_000;

let pendingSnapshot;
let cachedSnapshot;
let expiresAt = 0;

async function readListens(path) {
  const response = await fetch(`${userUrl}/${path}`, {
    headers: {
      Accept: "application/json",
      "User-Agent": "KapsivRoom/1.0 (https://www.kapsiv.com)",
    },
    signal: AbortSignal.timeout(3500),
  });
  if (!response.ok) throw new Error(`ListenBrainz returned HTTP ${response.status}`);
  if (!response.headers.get("content-type")?.includes("application/json")) {
    throw new Error("ListenBrainz returned a non-JSON response");
  }

  const data = await response.json();
  if (!Array.isArray(data?.payload?.listens)) {
    throw new Error("ListenBrainz response is missing its listens array");
  }
  return data.payload.listens;
}

async function tryReadListens(path) {
  try {
    return await readListens(path);
  } catch (error) {
    console.warn(`ListenBrainz ${path}: ${error.message}`);
    return null;
  }
}

async function loadSnapshot() {
  const startedAt = Date.now();
  const recent = await tryReadListens("listens?count=11");
  // ListenBrainz asks clients to send at most one request per second.
  const delay = 1000 - (Date.now() - startedAt);
  if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
  const playingNow = await tryReadListens("playing-now");
  return { recent, playingNow };
}

export default async function handler(request, response) {
  if (request.method !== "GET") {
    response.setHeader("Allow", "GET");
    return response.status(405).json({ error: "Method not allowed" });
  }

  if (!cachedSnapshot || Date.now() >= expiresAt) {
    pendingSnapshot ??= loadSnapshot()
      .then((snapshot) => {
        cachedSnapshot = snapshot;
        expiresAt = Date.now() + cacheDurationMs;
        return snapshot;
      })
      .finally(() => {
        pendingSnapshot = undefined;
      });
    await pendingSnapshot;
  }

  if (!cachedSnapshot.recent && !cachedSnapshot.playingNow) {
    response.setHeader("Cache-Control", "no-store");
    return response.status(503).json({ error: "ListenBrainz data temporarily unavailable" });
  }
  response.setHeader("Cache-Control", "public, max-age=0, s-maxage=15");
  return response.status(200).json(cachedSnapshot);
}
