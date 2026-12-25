// Each project (repository) gets one of a small set of theme-aware colours,
// used for its sidebar header label and the stripe beside its workspaces.
// Derived from the repo id so a project keeps its colour across restarts,
// reorders and renames; with more projects than colours, some will share.
export const PROJECT_COLOR_COUNT = 6;

export function projectColorIndex(repoId: string): number {
	let hash = 0;
	for (let i = 0; i < repoId.length; i += 1) {
		hash = (hash * 31 + repoId.charCodeAt(i)) >>> 0;
	}
	return (hash % PROJECT_COLOR_COUNT) + 1;
}

export function projectColorVar(repoId: string): string {
	return `var(--project-color-${projectColorIndex(repoId)})`;
}
