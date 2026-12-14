# Third-party notices

The ICPC Tools engine and presentation ports retain the ICPC Software License,
Copyright (C) 2019 ICPC Foundation. The full text is included in
`licenses/ICPC-Software-License.txt`. Commercial or income-generating use
requires the Foundation’s written exception. The Foundation may revoke the
grant in writing. Users must disclose their source publicly and include the
license and copyright notice in distributed copies and derivatives.
Resolver-Web also carries Apache-2.0 and its original MIT notice, reproduced
in `licenses/Resolver-Web-Apache-2.0.txt` and `licenses/Resolver-original-MIT.txt`.
These grants confer no trademark rights. The scoring and rendering logic,
the `pres-*.js` presentation ports, the presentation geometry and the
digital-clock polygons derive from ICPC Tools and carry its separate license.

Contest Heros derives from TeX Gyre Heros under the GUST Font License.
Only the names and vertical metrics (ascent 750, descent 170, line gap 30)
were changed. The glyph outlines, metrics and hinted advance tables come from
this font. See `licenses/GUST-FONT-LICENSE.txt`. The two default logo paths
contain the same organizer-supplied artwork. School logos are bundled from
the Hydro Contest Team School Logo Registry and belong to their institutions.
The registry supplies the names, aliases and school logos at https://avatar.hydrooj.com/.

## Upstream platform components

Resolver-Web's platform distribution credits Express and its dependencies,
React and React DOM (MIT), Vite (MIT), TypeScript and hls.js (Apache-2.0).
Upstream distributes their licenses with the npm packages and its notices
for Redux, styled-components, Lodash, Luxon and html2canvas in
`public/licenses/frontend-dependencies.txt`. Its earlier DM Sans font is
Copyright 2014 The DM Sans Project Authors, licensed under SIL OFL 1.1.

ICPC Live supplies the overlay components from commit
`200c82f81ffdea91ffec9cc17b314ffc72436a0f` of https://github.com/icpc/live-v3.
This plugin includes its MIT notice in `licenses/ICPC-Live-MIT.txt` and
`public/hydro-live/LICENSE.txt`. Its source and patch are recorded in
`live/UPSTREAM.json`.

The optional upstream Compose deployment uses MediaMTX (MIT) and Alpine's
FFmpeg build with GPL-enabled codecs including libx264. Those services retain
their respective licenses. Source and build recipes are available from
https://github.com/bluenviron/mediamtx,
https://gitlab.alpinelinux.org/alpine/aports/-/tree/master/community/ffmpeg
and https://ffmpeg.org/download.html.

## Noto Sans SC

Chinese presentation text embeds the unmodified Noto Sans SC variable font from
[Google Fonts](https://github.com/google/fonts/tree/main/ofl/notosanssc).
Copyright 2014–2021 Adobe. Licensed under SIL Open Font License 1.1;
see `licenses/Noto-Sans-SC-OFL.txt`. Source metadata and SHA-256 are recorded
in `resolver/public/assets/font/noto-sans-sc.json`.
