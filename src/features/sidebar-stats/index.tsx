// Bottom-of-sidebar readouts: plan limits and workspace storage.
import { useSettings } from "@/lib/settings";
import { PlanLimits } from "./plan-limits";
import { StorageSection } from "./storage";

export function SidebarStats({
	selectedWorkspaceId,
}: {
	selectedWorkspaceId: string | null;
}) {
	const { settings } = useSettings();
	return (
		<div className="shrink-0" data-sidebar-stats>
			{/* Same switch as the composer's usage indicator: one setting
			    decides whether Helmor asks the providers for usage at all. */}
			{settings.showUsageStats ? <PlanLimits /> : null}
			<StorageSection selectedWorkspaceId={selectedWorkspaceId} />
		</div>
	);
}
