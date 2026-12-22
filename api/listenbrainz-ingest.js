import { get, put } from "@vercel/blob";
import { createClient } from "redis";

const CSV_HEADER = "uts,utc_time,artist,artist_mbid,album,album_mbid,track,track_mbid";
const CSV_PATH = process.env.SCROBBLES_BLOB_PATH || "reflectiv/scrobbles.csv";
const BLOB_ACCESS = process.env.SCROBBLES_BLOB_ACCESS || "private";
const LAST_UTS_KEY = "listenbrainz:last_uts";
const REDIS_URL = process.env.REDIS_URL || process.env.STORAGE_REDIS_URL;
const LISTENBRAINZ_USER = process.env.LISTENBRAINZ_USER || "kapsiv";
const LISTENBRAINZ_API_ROOT = "https://api.listenbrainz.org/1";
const MAX_PAGE_SIZE = 100;
const MAX_PAGES = 100;
const IMPORT_LOOKBACK_SECONDS = 30 * 24 * 60 * 60;

function normalizeAuth(header) {
  if (!header) return "";
  if (header.startsWith("Bearer ")) return header.slice(7).trim();
  return header.trim();
}

function getAuthHeader(request) {
  if (!request?.headers) return "";
  if (typeof request.headers.get === "function") {
    return request.headers.get("authorization") || "";
  }
  return request.headers.authorization || request.headers.Authorization || "";
}

function isAuthorized(request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return true;
  return normalizeAuth(getAuthHeader(request)) === secret;
}

function csvEscape(value) {
  const str = String(value ?? "");
  return `"${str.replace(/"/g, '""')}"`;
}

function parseCsvRows(csvText) {
  return csvText
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function getLastUtsFromCsv(csvText) {
  const rows = parseCsvRows(csvText);
  if (rows.length <= 1) return 0;

  for (let i = rows.length - 1; i >= 1; i -= 1) {
    const firstCell = rows[i].split(",", 1)[0].replace(/"/g, "").trim();
    const uts = Number(firstCell);
    if (Number.isFinite(uts)) return uts;
  }

  return 0;
}

function getExistingUtsFromCsv(csvText) {
  return new Set(
    parseCsvRows(csvText)
      .slice(1)
      .map((row) => Number(row.split(",", 1)[0].replace(/"/g, "").trim()))
      .filter(Number.isFinite),
  );
}

async function fetchExistingCsv(seedUrl) {
  try {
    const blob = await get(CSV_PATH, { access: BLOB_ACCESS });
    if (blob) {
      return { text: await new Response(blob.stream).text() };
    }
  } catch (err) {
    if (err?.code !== "BLOB_NOT_FOUND") throw err;
  }

  if (seedUrl) {
    const res = await fetch(seedUrl);
    if (res.ok) return { text: await res.text() };
  }

  return { text: `${CSV_HEADER}\n` };
}

async function withRedisClient(fn) {
  if (!REDIS_URL) return null;
  const client = createClient({ url: REDIS_URL });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.quit();
  }
}

function formatUtcTime(uts) {
  return new Date(uts * 1000).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  });
}

function mapListen(listen) {
  const metadata = listen?.track_metadata;
  const mapping = metadata?.mbid_mapping || {};
  const additional = metadata?.additional_info || {};
  const uts = Number(listen?.listened_at);

  if (!Number.isFinite(uts) || !metadata?.artist_name || !metadata?.track_name) return null;

  return {
    uts,
    utc_time: formatUtcTime(uts),
    artist: metadata.artist_name,
    artist_mbid: mapping.artist_mbids?.[0] || additional.artist_mbids?.[0] || "",
    album: metadata.release_name || "",
    album_mbid: mapping.release_mbid || additional.release_mbid || "",
    track: metadata.track_name,
    track_mbid: mapping.recording_mbid || additional.recording_mbid || "",
  };
}

async function fetchRecentTracks(afterUts) {
  const tracks = [];
  let maxTs = null;

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const url = new URL(
      `${LISTENBRAINZ_API_ROOT}/user/${encodeURIComponent(LISTENBRAINZ_USER)}/listens`,
    );
    url.searchParams.set("count", String(MAX_PAGE_SIZE));
    if (maxTs) url.searchParams.set("max_ts", String(maxTs));

    const res = await fetch(url, {
      headers: { "User-Agent": "room-portfolio-reflectiv/2.0" },
    });
    if (!res.ok) throw new Error(`ListenBrainz API error: ${res.status}`);
    if (!res.headers.get("content-type")?.includes("application/json")) {
      throw new Error("ListenBrainz returned a non-JSON response");
    }

    const data = await res.json();
    const listens = Array.isArray(data?.payload?.listens) ? data.payload.listens : [];
    if (!listens.length) break;

    listens.forEach((listen) => {
      const track = mapListen(listen);
      if (track && track.uts > afterUts) tracks.push(track);
    });

    const oldestUts = Math.min(...listens.map((listen) => Number(listen?.listened_at)));
    if (!Number.isFinite(oldestUts) || oldestUts <= afterUts || listens.length < MAX_PAGE_SIZE) break;
    maxTs = oldestUts;
  }

  return tracks;
}

function buildCsvLines(tracks) {
  return tracks
    .map((track) =>
      [
        track.uts,
        track.utc_time,
        track.artist,
        track.artist_mbid,
        track.album,
        track.album_mbid,
        track.track,
        track.track_mbid,
      ]
        .map(csvEscape)
        .join(","),
    )
    .join("\n");
}

export default async function handler(request, response) {
  if (request.method !== "GET") {
    response.status(405).json({ error: "Method not allowed" });
    return;
  }

  if (!isAuthorized(request)) {
    response.status(401).json({ error: "Unauthorized" });
    return;
  }

  const host = request.headers?.host || request.headers?.["x-forwarded-host"];
  const proto = request.headers?.["x-forwarded-proto"] || "https";
  const baseOrigin = host ? `${proto}://${host}` : null;
  const seedUrl = baseOrigin ? new URL("/data/scrobbles.csv", baseOrigin).toString() : null;
  const { text: existingCsv } = await fetchExistingCsv(seedUrl);
  const fallbackLastUts = getLastUtsFromCsv(existingCsv);

  let storedLastUts = NaN;
  if (REDIS_URL) {
    storedLastUts = Number(await withRedisClient((client) => client.get(LAST_UTS_KEY)));
  }
  const lastUts = Number.isFinite(storedLastUts) && storedLastUts > 0
    ? storedLastUts
    : fallbackLastUts;

  // Re-read a rolling window so a delayed Last.fm history import into
  // ListenBrainz can fill gaps without duplicating rows already in the CSV.
  const fetchAfterUts = Math.max(0, lastUts - IMPORT_LOOKBACK_SECONDS);
  const existingUts = getExistingUtsFromCsv(existingCsv);
  const tracks = await fetchRecentTracks(fetchAfterUts);
  const uniqueTracks = [...new Map(
    tracks.map((track) => [`${track.uts}\u0000${track.artist}\u0000${track.track}`, track]),
  ).values()]
    .filter((track) => !existingUts.has(track.uts))
    .sort((a, b) => a.uts - b.uts);

  if (!uniqueTracks.length) {
    response.status(200).json({ appended: 0, lastUts });
    return;
  }

  const needsNewline = existingCsv && !existingCsv.endsWith("\n");
  const updatedCsv = `${existingCsv}${needsNewline ? "\n" : ""}${buildCsvLines(uniqueTracks)}\n`;

  await put(CSV_PATH, updatedCsv, {
    access: BLOB_ACCESS,
    contentType: "text/csv",
    cacheControlMaxAge: 60,
    allowOverwrite: true,
  });

  const newLastUts = Math.max(lastUts, uniqueTracks.at(-1)?.uts || lastUts);
  if (REDIS_URL) {
    await withRedisClient((client) => client.set(LAST_UTS_KEY, String(newLastUts)));
  }

  response.status(200).json({ appended: uniqueTracks.length, lastUts: newLastUts });
}
