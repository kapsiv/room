const MUSICBRAINZ_RELEASES_URL = "https://musicbrainz.org/ws/2/release/";

function cleanQuery(value) {
  return String(value || "").trim().slice(0, 200);
}

function escapeSearchValue(value) {
  return value.replace(/([\\"])/g, "\\$1");
}

function getHeader(request, name) {
  if (typeof request.headers?.get === "function") return request.headers.get(name);
  return request.headers?.[name] || request.headers?.[name.toLowerCase()] || "";
}

async function getCoverArt(releaseMbid) {
  let res;
  try {
    res = await fetch(`https://coverartarchive.org/release/${encodeURIComponent(releaseMbid)}`);
  } catch {
    return "";
  }
  if (!res.ok) return "";

  const data = await res.json();
  const images = Array.isArray(data?.images) ? data.images : [];
  const cover = images.find((image) => image?.front) || images[0];
  const imageUrl = cover?.thumbnails?.large || cover?.thumbnails?.small || cover?.image || "";
  return imageUrl.replace(/^http:\/\//u, "https://");
}

async function fetchMusicBrainz(url, headers) {
  let res = await fetch(url, { headers });
  if (res.status !== 429 && res.status !== 503) return res;

  await new Promise((resolve) => setTimeout(resolve, 1100));
  res = await fetch(url, { headers });
  return res;
}

export default async function handler(request, response) {
  if (request.method !== "GET") {
    response.status(405).json({ error: "Method not allowed" });
    return;
  }

  const artist = cleanQuery(request.query?.artist);
  const release = cleanQuery(request.query?.release);
  if (!artist || !release) {
    response.status(400).json({ error: "artist and release are required" });
    return;
  }

  const url = new URL(MUSICBRAINZ_RELEASES_URL);
  url.searchParams.set(
    "query",
    `release:"${escapeSearchValue(release)}" AND artist:"${escapeSearchValue(artist)}"`,
  );
  url.searchParams.set("fmt", "json");
  url.searchParams.set("limit", "5");

  const origin = getHeader(request, "origin") || "https://www.kapsiv.com";
  const searchRes = await fetchMusicBrainz(url, {
    "User-Agent": `room-portfolio/2.0 (${origin})`,
  });
  if (!searchRes.ok) {
    response.status(502).json({ error: `MusicBrainz request failed: ${searchRes.status}` });
    return;
  }

  const data = await searchRes.json();
  const releases = Array.isArray(data?.releases) ? data.releases : [];

  for (const match of releases) {
    if (!match?.id) continue;
    const imageUrl = await getCoverArt(match.id);
    if (!imageUrl) continue;

    response.setHeader("Cache-Control", "public, s-maxage=86400, stale-while-revalidate=604800");
    response.status(200).json({ imageUrl, releaseMbid: match.id });
    return;
  }

  response.setHeader("Cache-Control", "public, s-maxage=3600");
  response.status(404).json({ error: "No cover art found" });
}
