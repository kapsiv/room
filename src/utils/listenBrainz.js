const LISTENBRAINZ_USER = "kapsiv";
const LISTENBRAINZ_API_ROOT = "https://api.listenbrainz.org/1";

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

async function fetchListens(path) {
  const res = await fetch(`${LISTENBRAINZ_API_ROOT}${path}`, { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`ListenBrainz request failed: ${res.status}`);
  }

  const data = await res.json();
  return Array.isArray(data?.payload?.listens) ? data.payload.listens : [];
}

export async function fetchNowPlayingTrack() {
  const playingNow = await fetchListens(`/user/${encodeURIComponent(LISTENBRAINZ_USER)}/playing-now`);
  const current = mapListen(playingNow[0], true);
  if (current) return current;

  const recent = await fetchListens(`/user/${encodeURIComponent(LISTENBRAINZ_USER)}/listens?count=1`);
  return mapListen(recent[0], false);
}

export async function fetchRecentTracks(limit = 11) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 11));
  const [playingNow, recent] = await Promise.all([
    fetchListens(`/user/${encodeURIComponent(LISTENBRAINZ_USER)}/playing-now`),
    fetchListens(`/user/${encodeURIComponent(LISTENBRAINZ_USER)}/listens?count=${safeLimit}`),
  ]);

  const tracks = [];
  const current = mapListen(playingNow[0], true);
  if (current) tracks.push(current);

  tracks.push(...recent.map((listen) => mapListen(listen, false)).filter(Boolean));
  return tracks.slice(0, safeLimit);
}
