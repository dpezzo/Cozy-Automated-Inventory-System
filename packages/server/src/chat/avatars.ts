/**
 * Small images the public chat routes serve. The Alpine Dryers mark is the white version of the icon already
 * published on alpinedryers.com (its pinned-tab icon), so the chat header matches the site without anyone
 * hosting a separate file. Served by GET /api/chat/avatar/<name>.svg.
 */
export const AVATARS: Record<string, string> = {
  alpine: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 700 700" width="64" height="64"><g transform="translate(0.000000,700.000000) scale(0.100000,-0.100000)" fill="#ffffff" stroke="none"><path d="M3865 5106 c-41 -19 -2941 -2923 -2955 -2959 -29 -80 1 -161 74 -196 49 -24 84 -26 129 -7 19 8 584 566 1422 1404 765 766 1393 1392 1396 1392 5 0 1280 -1270 1346 -1342 l22 -23 -993 0 -993 0 -40 -27 c-93 -62 -97 -186 -7 -254 l37 -29 1770 -1 1769 -1 41 22 c109 57 108 212 -1 271 -32 17 -68 18 -586 19 l-551 0 -848 848 c-467 467 -865 860 -884 873 -41 27 -100 31 -148 10z"/> <path d="M2508 4597 c-33 -8 -214 -185 -1248 -1219 -1320 -1319 -1247 -1241 -1221 -1329 31 -101 129 -146 219 -100 45 24 2414 2393 2435 2436 29 58 2 160 -52 192 -34 21 -94 30 -133 20z"/> <path d="M6237 2441 c528 -527 522 -523 609 -506 88 16 145 124 111 207 -10 24 -146 167 -391 412 l-376 376 -221 0 -222 0 490 -489z"/></g></svg>`,
};
