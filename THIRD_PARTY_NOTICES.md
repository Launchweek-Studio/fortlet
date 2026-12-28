# What Fortlet is built with

`corepack pnpm install` downloads all of this, and each part keeps its own licence. The only copied code is the set of small page parts in `components/ui`, which started from [shadcn/ui](https://ui.shadcn.com) (MIT, full text at the end). Made on 2026-12-19 on a Mac with an Apple chip, with `corepack pnpm licenses list --prod`.

- **Anthropic's Claude Agent SDK is not open source.** It falls under [Anthropic's own terms](https://code.claude.com/docs/en/legal-and-compliance).
- `sharp-libvips`, which comes with Next.js, is under the LGPL. Nothing here is under the GPL or AGPL.

## Logos of other companies

The files in `public/ai-logos` are not under Fortlet's licence. They are used only to show which AI is meant. Fortlet is an independent project: none of these companies made, sponsors or endorses it.

- The Blossom belongs to OpenAI. File and rules: <https://openai.com/brand/>
- The Grok Build mark belongs to SpaceXSI, the maker of Grok. File and rules: <https://spacexsi.com/legal/brand-guidelines>

If you change Fortlet, keep these files as they are, or take them out.

## MIT

@babel/code-frame 7.29.20, @babel/compat-data 7.29.17, @babel/core 7.29.20, @babel/generator 7.29.20, @babel/helper-annotate-as-pure 7.29.17, @babel/helper-compilation-targets 7.29.17, @babel/helper-create-class-features-plugin 7.29.20, @babel/helper-globals 7.29.17, @babel/helper-member-expression-to-functions 7.29.18, @babel/helper-module-imports 7.29.17, @babel/helper-module-transforms 7.29.20, @babel/helper-optimise-call-expression 7.29.17, @babel/helper-plugin-utils 7.29.17, @babel/helper-replace-supers 7.29.17, @babel/helper-skip-transparent-expression-wrappers 7.29.17, @babel/helper-string-parser 7.29.20, @babel/helper-validator-identifier 7.29.20, @babel/helper-validator-option 7.29.17, @babel/helpers 7.29.20, @babel/parser 7.29.20, @babel/plugin-syntax-jsx 7.29.17, @babel/plugin-syntax-typescript 7.29.17, @babel/plugin-transform-modules-commonjs 7.29.17, @babel/plugin-transform-typescript 7.29.20, @babel/preset-typescript 7.29.17, @babel/runtime 7.29.20, @babel/template 7.29.17, @babel/traverse 7.29.20, @babel/types 7.29.20, @base-ui/react 1.9.0, @base-ui/utils 0.5.0, @floating-ui/core 1.8.0, @floating-ui/dom 1.8.0, @floating-ui/react-dom 2.1.9, @floating-ui/utils 0.2.12, @hono/node-server 2.1.13, @img/colour 1.1.0, @jridgewell/gen-mapping 0.3.13, @jridgewell/remapping 2.3.5, @jridgewell/resolve-uri 3.1.3, @jridgewell/sourcemap-codec 1.6.0, @jridgewell/trace-mapping 0.3.31, @modelcontextprotocol/sdk 1.32.2, @next/env 16.5.2, @next/safe-image-optimization 0.0.5, @next/safe-image-optimization-darwin-arm64 0.0.5, @next/swc-darwin-arm64 16.5.2, @nodelib/fs.scandir 2.1.5, @nodelib/fs.stat 2.0.5, @nodelib/fs.walk 1.2.8, @sec-ant/readable-stream 0.4.1, @shadcn/registry 0.3.1, @shikijs/core 4.6.1, @shikijs/engine-javascript 4.6.1, @shikijs/engine-oniguruma 4.6.1, @shikijs/langs 4.6.1, @shikijs/primitive 4.6.1, @shikijs/themes 4.6.1, @shikijs/types 4.6.1, @shikijs/vscode-textmate 10.1.0, @sindresorhus/merge-streams 4.0.0, @stablelib/base64 1.0.1, @ts-morph/common 0.29.1, @types/debug 4.1.13, @types/estree 1.0.11, @types/estree-jsx 1.0.5, @types/hast 3.0.5, @types/mdast 4.0.4, @types/ms 2.1.0, @types/react 19.3.4, @types/unist 2.0.11 and 3.0.3, @types/validate-npm-package-name 4.0.2, accepts 2.0.0, ajv 8.20.0, ajv-formats 2.1.1 and 3.0.1, ansi-colors 4.1.3, ansi-regex 5.0.1 and 6.6.0, ast-types 0.16.3, atomically 1.7.0, bail 2.0.2, balanced-match 4.0.4, better-sqlite3 13.2.0, body-parser 2.4.0, brace-expansion 5.1.5, braces 3.0.3, browserslist 4.29.6, bundle-name 4.1.1, bytes 3.1.2, call-bind-apply-helpers 1.0.2, call-bound 1.0.4, ccount 2.0.1, chalk 5.6.2, character-entities 2.0.2, character-entities-html4 2.1.0, character-entities-legacy 3.0.0, character-reference-invalid 2.0.1, cli-cursor 5.0.0, cli-spinners 2.9.2, client-only 0.0.1, clsx 2.1.1, cn 0.2.6 and 0.5.2, code-block-writer 13.0.3, comma-separated-tokens 2.0.3, commander 11.1.0 and 14.0.3, conf 10.2.0, content-disposition 2.0.1, content-type 1.0.5 and 2.1.0, convert-source-map 2.0.0, cookie 0.7.2, cookie-signature 1.2.2, cors 2.8.6, cross-spawn 7.1.2, csstype 3.2.4, debounce-fn 4.0.0, debug 4.4.3, decode-named-character-reference 1.3.0, dedent 1.7.2, deepmerge 4.3.1, default-browser 5.5.1, default-browser-id 5.0.1, define-lazy-prop 2.0.0 and 3.0.0, depd 2.0.0, dequal 2.0.3, devlop 1.1.0, dot-prop 6.0.1, dunder-proto 1.0.1, ee-first 1.1.1, emoji-regex 10.6.0, encodeurl 2.0.3, enquirer 2.4.1, env-paths 2.2.1, es-define-property 1.0.1, es-errors 1.3.0, es-object-atoms 1.1.2, escalade 3.2.0, escape-html 1.0.3, escape-string-regexp 5.0.0, estree-util-is-identifier-name 3.0.0, etag 1.8.1, eventsource 3.0.7, eventsource-parser 3.1.1, execa 5.1.1 and 9.6.1, express 5.3.0, express-rate-limit 8.7.6, extend 3.0.2, fast-deep-equal 3.1.3, fast-glob 3.3.3, fdir 6.5.0, figures 6.1.0, fill-range 7.1.1, finalhandler 2.1.1, find-up 3.0.0, forwarded 0.2.0, fresh 2.0.0, fs-extra 11.4.1, function-bind 1.1.2, fuzzysort 3.1.0, gensync 1.0.0-beta.2, get-east-asian-width 1.7.0, get-intrinsic 1.3.0, get-own-enumerable-keys 1.0.0, get-proto 1.0.1, get-stream 6.0.1 and 9.0.1, gopd 1.2.0, has-symbols 1.1.0, hasown 2.0.4, hast-util-to-html 9.0.7, hast-util-to-jsx-runtime 2.3.7, hast-util-whitespace 3.0.0, hono 4.13.27, html-url-attributes 3.0.1, html-void-elements 3.0.0, http-errors 2.0.1, iconv-lite 0.7.3, ignore 5.3.2, inline-style-parser 0.2.9, ip-address 10.7.7, ipaddr.js 1.9.1, is-alphabetical 2.0.1, is-alphanumerical 2.0.1, is-decimal 2.0.1, is-docker 2.2.1 and 3.0.0, is-extglob 2.1.1, is-glob 4.0.3, is-hexadecimal 2.0.1, is-in-ssh 1.0.0, is-inside-container 1.0.0, is-interactive 2.0.0, is-number 7.0.0, is-obj 2.0.0 and 3.0.0, is-plain-obj 4.1.0, is-promise 4.0.0, is-regexp 3.1.0, is-stream 2.0.1 and 4.0.1, is-unicode-supported 1.3.0 and 2.1.0, is-wsl 2.2.0 and 3.1.1, jose 6.3.1, js-tokens 4.0.0, jsesc 3.1.0, json-schema-to-ts 3.1.1, json-schema-traverse 1.0.0, json5 2.2.3, jsonfile 6.2.1, kleur 3.0.3 and 4.1.5, locate-path 3.0.0, log-symbols 6.0.0, longest-streak 3.1.0, markdown-table 3.1.0, math-intrinsics 1.1.0, mdast-util-find-and-replace 3.0.5, mdast-util-from-markdown 2.1.0, mdast-util-gfm 3.1.0, mdast-util-gfm-autolink-literal 2.1.2, mdast-util-gfm-footnote 2.1.0, mdast-util-gfm-strikethrough 2.0.1, mdast-util-gfm-table 2.0.1, mdast-util-gfm-task-list-item 2.0.1, mdast-util-mdx-expression 2.0.1, mdast-util-mdx-jsx 3.2.2, mdast-util-mdxjs-esm 2.0.1, mdast-util-phrasing 4.1.0, mdast-util-to-hast 13.2.2, mdast-util-to-markdown 2.2.6, mdast-util-to-string 4.0.0, media-typer 1.1.1, merge-descriptors 2.0.0, merge-stream 2.0.0, merge2 1.4.1, micromark 4.0.3, micromark-core-commonmark 2.0.4, micromark-extension-gfm 3.0.0, micromark-extension-gfm-autolink-literal 2.1.0, micromark-extension-gfm-footnote 2.1.0, micromark-extension-gfm-strikethrough 2.1.0, micromark-extension-gfm-table 2.1.2, micromark-extension-gfm-tagfilter 2.0.0, micromark-extension-gfm-task-list-item 2.1.0, micromark-factory-destination 2.0.1, micromark-factory-label 2.0.1, micromark-factory-space 2.1.0, micromark-factory-title 2.0.1, micromark-factory-whitespace 2.0.1, micromark-util-character 2.1.1, micromark-util-chunked 2.0.1, micromark-util-classify-character 2.0.1, micromark-util-combine-extensions 2.0.1, micromark-util-decode-numeric-character-reference 2.0.2, micromark-util-decode-string 2.0.1, micromark-util-edit-map 1.0.0, micromark-util-encode 2.0.1, micromark-util-html-tag-name 2.0.1, micromark-util-normalize-identifier 2.0.1, micromark-util-resolve-all 2.0.1, micromark-util-sanitize-uri 2.0.1, micromark-util-subtokenize 2.1.0, micromark-util-symbol 2.0.1, micromark-util-types 2.0.3, micromatch 4.0.8, mime-db 1.54.0, mime-types 3.0.2, mimic-fn 2.1.0 and 3.1.0, mimic-function 5.0.1, minimist 1.2.8, ms 2.1.3, nanoid 3.3.20, negotiator 1.1.0, next 16.5.2, node-addon-api 8.9.2, node-releases 2.0.69, npm-run-path 4.0.1 and 6.0.0, object-assign 4.1.1, object-inspect 1.14.0, object-treeify 1.1.33, on-finished 2.4.2, onetime 5.1.2 and 7.0.0, oniguruma-parser 0.12.2, oniguruma-to-es 4.3.6, open 8.4.2 and 11.0.4, ora 8.2.0, p-limit 2.3.0, p-locate 3.0.0, p-try 2.2.0, parse-entities 4.0.2, parse-ms 4.0.0, parseurl 1.3.3, path-browserify 1.0.1, path-exists 3.0.0, path-key 3.1.1 and 4.0.0, path-to-regexp 8.4.2, picomatch 2.3.2 and 4.0.7, pkce-challenge 5.0.2, pkg-up 3.1.0, postcss 8.5.23, postcss-selector-parser 7.2.1, powershell-utils 0.2.1, pretty-ms 9.3.1, prompts 2.4.2, property-information 7.2.0, proxy-addr 2.0.8, queue-microtask 1.2.3, range-parser 1.3.0, raw-body 3.0.2, react 19.3.1, react-dom 19.3.1, react-markdown 10.1.0, recast 0.23.21, regex 6.1.0, regex-recursion 6.0.2, regex-utilities 2.3.0, remark-gfm 4.0.1, remark-parse 11.0.0, remark-rehype 11.1.2, remark-stringify 11.0.0, require-from-string 2.0.2, reselect 5.3.0, restore-cursor 5.1.0, reusify 1.1.0, router 2.3.0, run-applescript 7.1.0, run-parallel 1.2.0, safer-buffer 2.1.2, scheduler 0.28.0, send 1.2.1, serve-static 2.2.1, shadcn 4.24.1, shebang-command 2.0.0, shebang-regex 3.0.0, shiki 4.6.1, side-channel 1.1.1, side-channel-list 1.0.1, side-channel-map 1.0.1, side-channel-weakmap 1.0.2, sisteransi 1.0.5, smart-buffer 4.2.0, socks 2.8.11, space-separated-tokens 2.0.2, standardwebhooks 1.3.0, statuses 2.0.2, stdin-discarder 0.2.2, string-width 7.2.0, stringify-entities 4.0.5, strip-ansi 6.0.1 and 7.2.0, strip-bom 3.0.0, strip-final-newline 2.0.0 and 4.0.0, style-to-object 2.0.2, styled-jsx 5.1.6, systeminformation 5.33.34, tiny-invariant 1.3.3, tinyglobby 0.2.17, to-regex-range 5.0.1, toidentifier 1.0.1, trim-lines 3.0.1, trough 2.2.0, ts-algebra 2.0.0, ts-morph 28.0.0, tsconfig-paths 4.2.0, tw-animate-css 1.5.0, type-is 2.1.0, undici 7.30.5, unicorn-magic 0.3.0, unified 11.0.5, unist-util-is 6.0.1, unist-util-position 5.0.0, unist-util-stringify-position 4.0.0, unist-util-visit 5.2.0, unist-util-visit-parents 6.1.0, universalify 2.0.1, unpipe 1.0.0, update-browserslist-db 1.4.0, use-sync-external-store 1.7.0, util-deprecate 1.0.2, vary 1.1.2, vfile 6.0.3, vfile-message 4.0.4, wsl-utils 1.0.1, yocto-spinner 1.2.2, yoctocolors 2.2.0, zod 4.6.7, zwitch 2.0.4

## ISC

@ungap/structured-clone 1.4.0, electron-to-chromium 1.5.510, fastq 1.20.5, glob-parent 5.1.2, inherits 2.0.4, isexe 2.0.0, lru-cache 5.1.1, lucide-react 1.93.0, once 1.4.0, picocolors 1.1.1, semver 6.3.2 and 7.8.6, setprototypeof 1.2.0, signal-exit 3.0.7 and 4.1.0, validate-npm-package-name 7.0.2, which 2.0.2 and 4.0.0, wrappy 1.0.2, yallist 3.1.1, yaml 2.9.1, zod-to-json-schema 3.25.2

## Apache-2.0

@anthropic-ai/sdk 1.22.0, @img/sharp-darwin-arm64 0.35.6, @modelcontextprotocol/core 2.5.0, @modelcontextprotocol/server 2.5.0, @opentelemetry/api 1.9.1 and 1.10.0, @swc/helpers 0.5.24, baseline-browser-mapping 2.11.44, class-variance-authority 0.7.1, detect-libc 2.1.2, drizzle-orm 0.45.4, human-signals 2.1.0 and 8.0.1, openai 7.77.0, sharp 0.35.6

## BSD-3-Clause

@dotenvx/dotenvx 1.75.1, @dotenvx/primitives 0.8.0, diff 8.0.4, fast-uri 3.1.9, qs 6.17.2, source-map 0.6.1, source-map-js 1.3.0

## BSD-2-Clause

dotenv 17.4.2, esprima 4.0.1, json-schema-typed 7.0.3 and 8.0.2, stringify-object 5.0.0

## BlueOak-1.0.0

@isaacs/nonrecursive-glob-match 1.1.0, graceful-fs 4.2.12, isexe 3.1.5, minimatch 11.0.13

## Anthropic's own terms

@anthropic-ai/claude-agent-sdk 0.3.354, @anthropic-ai/claude-agent-sdk-darwin-arm64 0.3.354

## (MIT OR CC0-1.0)

type-fest 4.41.0

## 0BSD

tslib 2.9.1

## CC-BY-4.0

caniuse-lite 1.0.30001834

## LGPL-3.0-or-later

@img/sharp-libvips-darwin-arm64 1.3.5

## Unlicense

fast-sha256 1.3.0

## Licence of the copied page parts (shadcn/ui)

MIT License

Copyright (c) 2023 shadcn

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
