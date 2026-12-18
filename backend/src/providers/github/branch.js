const slugify = require('slugify');
const { repoCoordinates } = require('./auth');

function createBranchName(ticketId, ticketTitle) {
  const slug = slugify(ticketTitle, {
    lower: true,
    strict: true,
    max: 50,
  });
  return `vibecode/ticket-${ticketId}-${slug}`;
}

async function createTicketBranch(api, projectRepo, ticketId, ticketTitle) {
  const branchName = createBranchName(ticketId, ticketTitle);
  const { owner, repo } = repoCoordinates(projectRepo);

  await api.createBranch(
    owner,
    repo,
    branchName,
    projectRepo.defaultBranch
  );

  return branchName;
}

async function deleteTicketBranch(api, projectRepo, branchName) {
  const { owner, repo } = repoCoordinates(projectRepo);
  return api.deleteBranch(owner, repo, branchName);
}

async function listTicketBranches(api, projectRepo) {
  const { owner, repo } = repoCoordinates(projectRepo);
  const branches = await api.listBranches(owner, repo);
  return branches.filter(b => b.startsWith('vibecode/ticket-'));
}

module.exports = {
  createBranchName,
  createTicketBranch,
  deleteTicketBranch,
  listTicketBranches,
};
