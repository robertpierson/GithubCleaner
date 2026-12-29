// GitHub OAuth App client ID. Not a secret: it is public by design.
// Register once at https://github.com/settings/applications/new
// (enable "Device Flow"), then paste the Client ID here.
export const CLIENT_ID = 'REPLACE_WITH_GITHUB_CLIENT_ID';

// "repo" is needed to see private repos. It also allows writes, so the extension
// never calls any write endpoint. Use "public_repo" to see only public repos.
export const SCOPE = 'repo';
