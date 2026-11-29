// The serialize addon's CommonJS build, loaded by path in session.ts to keep its typings (and the DOM's) out.
declare module '@xterm/addon-serialize/lib/addon-serialize.js' {
  const addon: unknown;
  export default addon;
}
