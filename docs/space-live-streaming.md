# Live from Space

DuneSub serves a public `/space-live` page and `/api/space/streams` catalog for official public NASA streams.

## Sources

- NASA+ Live: `https://plus.nasa.gov/`
- NASA Live on YouTube: `https://www.youtube.com/@NASA`

The YouTube player uses `youtube-nocookie.com`. DuneSub does not proxy, record, rebroadcast, or store source video data.

## Availability

Live coverage changes. Missing or offline broadcasts are handled by the provider. The catalog marks feeds as `scheduled-or-live` and does not claim that a feed is currently active.

## Security

- HTTPS source URLs only
- No API tokens or private stream credentials
- No server-side media proxy
- Privacy-enhanced YouTube embed
- Public route with bounded static metadata
