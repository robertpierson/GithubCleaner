# GitHub Cleaner

Finds old, empty, and copy-pasted repos in your GitHub account and suggests which to delete.
Read-only: it never deletes anything.

Needs the [gh CLI](https://cli.github.com/), logged in (`gh auth login`). Node 18+.

```sh
node tools/repo-audit.mjs                  # scan your repos
node tools/repo-audit.mjs --stale-days 30  # stale threshold (default 180)
node tools/repo-audit.mjs --selftest       # run the logic check
```

## Browser extension

`extension/` is a Chrome/Edge extension with the same scan and a results page.

1. Chrome: open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, pick the `extension` folder.
2. Click the GitHub Cleaner icon, then **Connect GitHub**. Enter the short code on github.com. You never handle a token.
3. Click **Scan my GitHub**.

Setup for the author (once): register a GitHub OAuth App with **Device Flow** enabled, then put its Client ID in `extension/config.js`.

Flags:
- **same code as X**: byte-identical content to another repo (the newest copy is kept)
- **empty repo**
- **Untouched for N+ days** with zero stars
- **fork**: shown for review only


## License

MIT. See [LICENSE](LICENSE). Contributions welcome: open an issue or a pull request.
