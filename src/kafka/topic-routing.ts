const PROFILE_TO_WORKER: Record<string, string> = {
  'research-agent': 'run',
  'code-agent': 'run',
  'swarm': 'swarm',
};

export function getTopics(agentProfile: string) {
  const worker = PROFILE_TO_WORKER[agentProfile] || 'run';
  return {
    requested: `agent.${worker}.requested`,
    events: `agent.${worker}.events`,
    results: `agent.${worker}.results`,
    approvals: `agent.${worker}.approvals`,
  };
}

export function getAllResultTopics(): string[] {
  const workers = [...new Set(Object.values(PROFILE_TO_WORKER))];
  return workers.map(w => `agent.${w}.results`);
}

export function getAllEventTopics(): string[] {
  const workers = [...new Set(Object.values(PROFILE_TO_WORKER))];
  return workers.map(w => `agent.${w}.events`);
}

export function getAllApprovalTopics(): string[] {
  const workers = [...new Set(Object.values(PROFILE_TO_WORKER))];
  return workers.map(w => `agent.${w}.approvals`);
}
