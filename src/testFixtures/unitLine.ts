/** The line by which a unit starts this source of the repo, with what follows it: by the Node that `.node-version` names, and by no other. */
export const startLine = (source: string): string =>
  `ExecStart=/bin/sh -c 'exec "$$\{OSPEX_NODEJS_HOME}/node-v$$(cat .node-version)-linux-x64/bin/node" --import tsx ${source}'`;
