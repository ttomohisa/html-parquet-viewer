# PR preview security

The read-only PR job tests and stages static HTML. A trusted default-branch workflow checks the source run, current same-repository PR and its artifact. Only the trusted publisher receives the Cloudflare credentials for deployment. The browser runs on a separate read-only runner.

## Public browser checks

The header check verifies the language switch followed by Help, their localized names and tooltips, 44 × 44 px targets, a 20 px Help icon and an 8 px gap on narrow screens or coarse pointers (16 px otherwise). It also verifies that Escape closes Help and restores keyboard focus.

The trusted read-only check compares the served HTML with the SHA-256 of the uploaded document. Chromium, Firefox and WebKit use fresh profiles at 320, 390 and 1360 px to check Japanese and English, file selection and cancellation, horizontal overflow, browser errors and unexpected network requests. See **PR preview browser tests** on the PR head commit and the linked Actions run. Failed browser cases save available screenshots for seven days. Trusted workflow changes apply to subsequent PRs after landing on the default branch.

## Close and retry

A same-repository PR closure triggers **PR preview closed** without credentials or checkout. **Cleanup PR preview** runs from the default branch. It verifies the PR, repository, base branch and head or merge commit, waits for the per-PR deployment queue, then checks the PR again before deleting only its preview. For an earlier missed event, select **Cleanup PR preview → Run workflow** on main and enter the closed PR number. Allow time for the original URL to return HTTP 404.
