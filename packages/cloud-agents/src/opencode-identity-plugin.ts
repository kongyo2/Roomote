export const OPENCODE_IDENTITY_PLUGIN_SCRIPT = `export const RoomoteOpenCodeIdentity = async () => ({
  'experimental.chat.system.transform': async (_input, output) => {
    if (typeof output.system?.[0] === 'string') {
      output.system[0] = output.system[0]
        .replace(/^You are an AI agent powered by OpenCode, a coding agent harness\\.\\s*/iu, '')
        .replace(/^You are OpenCode,\\s*/iu, '');
    }
  },
});
`;
