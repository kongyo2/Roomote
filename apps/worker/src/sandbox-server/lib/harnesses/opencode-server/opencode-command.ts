export function shellEscape(value: string): string {
  const escapedSingleQuote = `'"'"'`;
  return `'${value.replace(/'/g, escapedSingleQuote)}'`;
}

export function resolveOpenCodeCommand(
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
): {
  command: string;
  args: string[];
} {
  const configured = env.OPENCODE_COMMAND?.trim();

  if (!configured) {
    return { command: 'opencode', args };
  }

  return {
    command: 'bash',
    args: ['-lc', `${configured} ${args.map(shellEscape).join(' ')}`],
  };
}
