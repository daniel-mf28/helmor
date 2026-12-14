import { useLocalizedNode } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export function NoticeBanner({
	tone,
	icon,
	children,
}: {
	tone: "warning" | "error";
	icon?: React.ReactNode;
	children: React.ReactNode;
}) {
	const localizedChildren = useLocalizedNode(children);
	const palette =
		tone === "error"
			? "border-destructive/30 bg-destructive/5 text-destructive"
			: "border-amber-500/30 bg-amber-500/5 text-amber-600 dark:text-amber-400";
	return (
		<div
			role={tone === "error" ? "alert" : undefined}
			className={cn(
				"flex min-w-0 items-start gap-2 rounded-md border px-3 py-2 text-small",
				palette,
			)}
		>
			{icon ? <span className="mt-0.5 shrink-0">{icon}</span> : null}
			<span className="min-w-0 break-words leading-5">{localizedChildren}</span>
		</div>
	);
}
