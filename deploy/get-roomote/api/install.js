const { DEFAULT_REF, fetchRawFile, sendTextFile } = require('./_github');

module.exports = async (req, res) => {
  const upstream = await fetchRawFile(DEFAULT_REF, 'deploy/install.sh');
  if (!upstream.ok) {
    res
      .status(502)
      .send(`failed to fetch install.sh (upstream ${upstream.status})\n`);
    return;
  }
  sendTextFile(res, await upstream.text(), 300);
};
