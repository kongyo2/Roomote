import {
  getEffectiveGitHubAppSlug,
  isGitHubRoomoteMentionEnabled,
  Schemas as GitHubSchemas,
} from '@roomote/github';

const escapeRegExp = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const isMention = (comment: {
  body: string;
  user: { login: string } | null;
}) => {
  if (!comment.user?.login) {
    return false;
  }

  const appSlug = getEffectiveGitHubAppSlug();
  const acceptedSlugs = isGitHubRoomoteMentionEnabled()
    ? [appSlug, 'roomote']
    : [appSlug];
  const mentionPattern = new RegExp(
    `(^|[^\\w.-])@(?:${acceptedSlugs.map(escapeRegExp).join('|')})(?![\\w-])`,
    'i',
  );

  return (
    mentionPattern.test(comment.body) &&
    !GitHubSchemas.isRoomoteGitHubLogin(comment.user.login)
  );
};
