'use strict';

// The close notification has no permissions. Never use its title as a resource name.
async function resolve({ context, github, core }, env = process.env) {
  const repository = context.payload.repository;
  const sameRepo = r => r?.id === repository.id && r.full_name === repository.full_name;
  if (context.ref !== 'refs/heads/' + repository.default_branch ||
      repository.full_name !== context.repo.owner + '/' + context.repo.repo ||
      !Number.isSafeInteger(repository.id) || repository.id <= 0) {
    throw new Error('Unexpected cleanup repository or branch');
  }

  let number, run;
  if (context.eventName === 'workflow_dispatch') {
    number = context.payload.inputs?.pr_number;
  } else {
    run = context.payload.workflow_run;
    if (context.eventName !== 'workflow_run' || run?.event !== 'pull_request' ||
        run.path !== '.github/workflows/preview-closed.yml' || run.conclusion !== 'success' ||
        !sameRepo(run.repository) || !sameRepo(run.head_repository) ||
        !/^[a-f0-9]{40}$/.test(run.head_sha)) {
      throw new Error('Unexpected cleanup signal');
    }
    // GitHub can send an empty pull_requests array after merging.
    number = /^Close preview for PR ([1-9][0-9]*)$/.exec(run.display_title)?.[1];
  }
  if (typeof number !== 'string' || !/^[1-9][0-9]*$/.test(number) || !Number.isSafeInteger(Number(number))) {
    throw new Error('Invalid closed PR number');
  }

  const allowed = JSON.parse(env.ALLOWED_BASE_BRANCHES ?? '["main"]');
  if (!Array.isArray(allowed) || !allowed.length || !allowed.every(s => typeof s === 'string' && s)) {
    throw new Error('Invalid preview base branch configuration');
  }
  const { data: pr } = await github.rest.pulls.get({ ...context.repo, pull_number: Number(number) });
  if (pr.number !== Number(number) || pr.state !== 'closed' || !allowed.includes(pr.base.ref) ||
      !sameRepo(pr.base.repo) || !sameRepo(pr.head.repo) ||
      (run && run.head_sha !== pr.head.sha && !(pr.merged && run.head_sha === pr.merge_commit_sha))) {
    core.notice('Skipping cleanup for an open, stale or ineligible PR');
    return '';
  }
  return number;
}

async function remove(args, lockedNumber, env = process.env) {
  // Recheck after waiting for any deployment. The PR may have been reopened.
  const number = await resolve(args, env);
  if (!number) return;
  if (number !== lockedNumber) throw new Error('PR number does not match the deployment lock');

  const account = env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const token = env.CLOUDFLARE_API_TOKEN?.trim();
  if (!account && !token && args.context.eventName === 'workflow_run') {
    args.core.warning('Cloudflare is not configured. Skipped preview cleanup.');
    return;
  }
  if (!token || !/^[a-f0-9]{32}$/i.test(account || '')) throw new Error('Invalid Cloudflare configuration');
  const name = 'r' + args.context.payload.repository.id + '-pr-' + number;
  const url = 'https://api.cloudflare.com/client/v4/accounts/' + account + '/workers/workers/bk-previews/previews/' + name;
  const response = await fetch(url, {
    method: 'DELETE', headers: { Authorization: 'Bearer ' + token },
    redirect: 'error', signal: AbortSignal.timeout(30000)
  });
  const body = await response.json();
  if (response.ok && body.success === true) {
    args.core.info('Deleted preview ' + name);
    return;
  }
  // A PR can close without ever publishing, or a previous retry may have succeeded.
  const error = body.errors?.length === 1 && body.errors[0];
  if (response.status === 404 && body.success === false && error?.code === 10025 &&
      error.message === 'Preview not found.') {
    args.core.notice('Preview already absent: ' + name);
    return;
  }
  throw new Error('Cloudflare preview deletion failed for ' + name + ' (HTTP ' + response.status + ')');
}

module.exports = { resolve, remove };
