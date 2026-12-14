export const SPACE_STREAMS = Object.freeze([
  {
    id: 'nasa-plus-live',
    name: 'NASA+ Live',
    provider: 'NASA',
    sourceUrl: 'https://plus.nasa.gov/',
    embedUrl: 'https://plus.nasa.gov/',
    kind: 'nasa-plus',
  },
  {
    id: 'nasa-youtube-live',
    name: 'NASA Live on YouTube',
    provider: 'NASA',
    sourceUrl: 'https://www.youtube.com/@NASA',
    embedUrl: 'https://www.youtube-nocookie.com/embed/live_stream?channel=UCAWd5_7JhbQBe4dknZhsHJg',
    kind: 'youtube-live',
  },
]);

export function listSpaceStreams() {
  return SPACE_STREAMS.map((stream) => ({
    id: stream.id,
    name: stream.name,
    provider: stream.provider,
    sourceUrl: stream.sourceUrl,
    status: 'scheduled-or-live',
  }));
}
