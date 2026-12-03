/**
 * URL of a file served from `public/`, under the app's base path (`import.meta.env.BASE_URL`: `./` for the shipped
 * build, `/sub/` when started with `--base /sub/`). A root-absolute `/levels/x.json` ignores the base and breaks as
 * soon as the game is deployed to a subfolder. Accepts `levels/x.json`, `./levels/x.json` or `/levels/x.json`.
 */
export const assetUrl = (path: string, base: string = import.meta.env.BASE_URL): string => {
  const relative = path.replace(/^(\.?\/)+/, '');
  return `${base.endsWith('/') ? base : `${base}/`}${relative}`;
};
