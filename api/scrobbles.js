import { get } from "@vercel/blob";
import { parseCsv } from "../src/utils/parseCsv.js";

const CSV_PATH = process.env.SCROBBLES_BLOB_PATH || "reflectiv/scrobbles.csv";
const BLOB_ACCESS = process.env.SCROBBLES_BLOB_ACCESS || "private";

export default async function handler(request, response) {
  if (request.method !== "GET") {
    response.status(405).send("Method not allowed");
    return;
  }

  try {
    const blob = await get(CSV_PATH, { access: BLOB_ACCESS });
    if (blob) {
      response.setHeader("Cache-Control", "public, max-age=0, s-maxage=600");
      const text = await new Response(blob.stream).text();
      if (request.query?.view === "recent") {
        const tracks = parseCsv(text)
          .map((row) => ({
            title: row.track,
            artist: row.artist,
            album: row.album,
            listenedAt: Number(row.uts),
            isNowPlaying: false,
          }))
          .filter((track) => track.title && track.artist && track.listenedAt > 0)
          .sort((a, b) => b.listenedAt - a.listenedAt)
          .slice(0, 11);
        response.status(200).json({ tracks });
        return;
      }
      response.setHeader("Content-Type", "text/csv; charset=utf-8");
      response.status(200).send(text);
      return;
    }
  } catch (err) {
    if (err?.code !== "BLOB_NOT_FOUND") {
      response.status(500).send("Blob fetch failed");
      return;
    }
  }

  response.status(404).send("Scrobbles not found");
}
