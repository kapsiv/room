const LISTENBRAINZ_USER = "kapsiv";
const LISTENBRAINZ_API_ROOT = "https://api.listenbrainz.org/1";
const coverArtCache = new Map();
const coverArtOverrides = new Map([
  [
    "lily chou-chou\u0000kokyuu",
    "https://coverartarchive.org/release/c5c51584-23c3-3f3d-8bec-de5e091bb52c/6607110978-500.jpg",
  ],
]);

function normalizeCoverKey(value) {
  return String(value || "")
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[‐‑‒–—―]/gu, "-")
    .trim();
}

function getCoverArtUrl(trackMetadata) {
  const mapping = trackMetadata?.mbid_mapping;
  if (!mapping?.caa_release_mbid || !mapping?.caa_id) return "";

  return `https://coverartarchive.org/release/${encodeURIComponent(mapping.caa_release_mbid)}/${encodeURIComponent(mapping.caa_id)}-500.jpg`;
}

function mapListen(listen, isNowPlaying = false) {
  const metadata = listen?.track_metadata;
  const title = metadata?.track_name || "";
  const artist = metadata?.artist_name || "";

  if (!title || !artist) return null;

  return {
    title,
    artist,
    album: metadata?.release_name || "",
    imageUrl: getCoverArtUrl(metadata),
    isNowPlaying,
    listenedAt: Number(listen?.listened_at) || null,
  };
}

async function addFallbackCoverArt(track) {
  if (!track || track.imageUrl || !track.artist || !track.album) return track;

  const cacheKey = `${normalizeCoverKey(track.artist)}\u0000${normalizeCoverKey(track.album)}`;
  const override = coverArtOverrides.get(cacheKey);
  if (override) return { ...track, imageUrl: override };

  if (!coverArtCache.has(cacheKey)) {
    const params = new URLSearchParams({ artist: track.artist, release: track.album });
    const lookup = fetch(`/api/musicbrainz-cover?${params}`, {
      cache: "force-cache",
      signal: AbortSignal.timeout(3000),
    })
      .then(async (res) => (res.ok ? (await res.json())?.imageUrl || "" : ""))
      .catch(() => "");
    coverArtCache.set(cacheKey, lookup);
  }

  const imageUrl = await coverArtCache.get(cacheKey);
  return imageUrl ? { ...track, imageUrl } : track;
}

async function fetchListens(path) {
  const res = await fetch(`${LISTENBRAINZ_API_ROOT}${path}`, {
    cache: "no-store",
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) {
    throw new Error(`ListenBrainz request failed: ${res.status}`);
  }

  if (!res.headers.get("content-type")?.includes("application/json")) {
    throw new Error("ListenBrainz returned a non-JSON response");
  }
  const data = await res.json();
  if (!Array.isArray(data?.payload?.listens)) {
    throw new Error("ListenBrainz response is missing its listens array");
  }
  return data.payload.listens;
}

const userPath = `/user/${encodeURIComponent(LISTENBRAINZ_USER)}`;

async function tryFetchListens(path) {
  try {
    return await fetchListens(`${userPath}${path}`);
  } catch (error) {
    console.warn("ListenBrainz fetch failed:", error);
    return null;
  }
}

async function fetchSavedTracks() {
  try {
    const res = await fetch("/api/scrobbles?view=recent", {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data?.tracks) ? data.tracks : [];
  } catch (error) {
    console.warn("Saved listens fetch failed:", error);
    return [];
  }
}

export async function fetchNowPlayingTrack() {
  const playingNow = await tryFetchListens("/playing-now");
  const current = mapListen(playingNow?.[0], true);
  if (current) return addFallbackCoverArt(current);

  const recent = await tryFetchListens("/listens?count=1");
  const latest = mapListen(recent?.[0]);
  if (latest) return addFallbackCoverArt(latest);
  if (!playingNow || !recent) return (await fetchSavedTracks())[0] ?? null;
  return null;
}

export async function fetchRecentTracks(limit = 11) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 11));
  const [playingNow, recent] = await Promise.all([
    tryFetchListens("/playing-now"),
    tryFetchListens(`/listens?count=${safeLimit}`),
  ]);

  const tracks = [];
  const current = await addFallbackCoverArt(mapListen(playingNow?.[0], true));
  if (current) tracks.push(current);

  const completed = recent?.map((listen) => mapListen(listen)).filter(Boolean) ?? [];
  tracks.push(...(completed.length || (playingNow && recent) ? completed : await fetchSavedTracks()));
  return tracks.slice(0, safeLimit);
}
