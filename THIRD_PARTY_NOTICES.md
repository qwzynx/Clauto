# Third-party notices

Clauto uses the open-source components below. Each is licensed under its own terms, which the Clauto license does not change. The full license text of each component is installed with it, in `node_modules/<package>/LICENSE`.

## Shipped with the server

| Component | License | Copyright |
| --- | --- | --- |
| [Hono](https://github.com/honojs/hono) | MIT | Copyright (c) 2021 - present, Yusuke Wada and Hono contributors |
| [@hono/node-server](https://github.com/honojs/node-server) | MIT | Copyright (c) 2022 - present, Yusuke Wada and Hono contributors |
| [cross-spawn](https://github.com/moxystudio/node-cross-spawn) | MIT | Copyright (c) 2018 Made With MOXY Lda |
| [which](https://github.com/npm/node-which) | ISC | Copyright (c) Isaac Z. Schlueter and Contributors |
| [isexe](https://github.com/isaacs/isexe) | ISC | Copyright (c) Isaac Z. Schlueter and Contributors |
| [path-key](https://github.com/sindresorhus/path-key) | MIT | Copyright (c) Sindre Sorhus |
| [shebang-command](https://github.com/kevva/shebang-command) | MIT | Copyright (c) Kevin Mårtensson |
| [shebang-regex](https://github.com/sindresorhus/shebang-regex) | MIT | Copyright (c) Sindre Sorhus |
| [uqr](https://github.com/unjs/uqr) (QR codes for `clauto phone`) | MIT | Copyright (c) 2023 Anthony Fu; based on QR Code generator library, Copyright (c) Project Nayuki |
| [@xterm/headless](https://github.com/xtermjs/xterm.js) and @xterm/addon-serialize (the in-app terminal's screen, kept for reconnecting) | MIT | Copyright (c) 2017-2019, The xterm.js authors; Copyright (c) 2014-2016, SourceLair Private Company; Copyright (c) 2012-2013, Christopher Jeffrey |

## Downloaded for the desktop widget

Installed into `desktop/node_modules` only when the desktop widget is first turned on.

| Component | License | Copyright |
| --- | --- | --- |
| [Electron](https://github.com/electron/electron) | MIT | Copyright (c) Electron contributors, Copyright (c) 2013-2020 GitHub Inc. |

Electron includes Chromium and Node.js, each under its own licenses. Their notices are installed with it, in `desktop/node_modules/electron/dist/LICENSES.chromium.html`.

## Included in the web interface

| Component | License | Copyright |
| --- | --- | --- |
| [Svelte](https://github.com/sveltejs/svelte) | MIT | Copyright (c) 2016-2025 Svelte Contributors |
| [Tailwind CSS](https://github.com/tailwindlabs/tailwindcss) (generated styles) | MIT | Copyright (c) Tailwind Labs, Inc. |
| [Vite](https://github.com/vitejs/vite) (module preload helper) | MIT | Copyright (c) 2019-present, VoidZero Inc. and Vite contributors |
| [uqr](https://github.com/unjs/uqr) (the phone QR code) | MIT | Copyright (c) 2023 Anthony Fu; based on QR Code generator library, Copyright (c) Project Nayuki |
| [xterm.js](https://github.com/xtermjs/xterm.js) and @xterm/addon-fit (the in-app terminal) | MIT | Copyright (c) 2017-2019, The xterm.js authors; Copyright (c) 2014-2016, SourceLair Private Company; Copyright (c) 2012-2013, Christopher Jeffrey |
| [Inter](https://github.com/rsms/inter), via @fontsource-variable/inter | SIL Open Font License 1.1 | Copyright 2016 The Inter Project Authors |
| [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono), via @fontsource-variable/jetbrains-mono | SIL Open Font License 1.1 | Copyright 2020 The JetBrains Mono Project Authors |

The fonts are used unmodified, under the SIL Open Font License 1.1 (https://openfontlicense.org). The fonts themselves may not be sold on their own.

## MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## ISC License

Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
