import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function StatsSection({
	title,
	aside,
	children,
}: {
	title: string;
	aside?: ReactNode;
	children: ReactNode;
}) {
	return (
		<section className="border-t border-border/60 px-3.5 pb-2.5 pt-2.5">
			<div className="mb-2 flex items-baseline text-mini font-semibold uppercase tracking-[0.07em] text-muted-foreground">
				<span>{title}</span>
				{aside ? (
					<span className="ml-auto font-normal normal-case tracking-normal text-muted-foreground/70">
						{aside}
					</span>
				) : null}
			</div>
			{children}
		</section>
	);
}

/** Keep the theme accent in low-plan bars while prioritizing status colors. */
export function ThinBar({
	fraction,
	tone = "default",
}: {
	fraction: number;
	tone?: "default" | "warning" | "danger";
}) {
	const width = `${Math.min(100, Math.max(0, fraction * 100))}%`;
	return (
		<div className="h-[3px] w-full overflow-hidden rounded-full bg-foreground/10">
			<div
				className={cn(
					"h-full rounded-full transition-[width]",
					tone === "danger"
						? "bg-[color-mix(in_oklch,var(--status-danger)_90%,var(--primary))]"
						: tone === "warning"
							? "bg-[color-mix(in_oklch,var(--status-warning)_90%,var(--primary))]"
							: "bg-primary",
				)}
				style={{ width }}
			/>
		</div>
	);
}

export function StatLine({ label, value }: { label: string; value: string }) {
	return (
		<div className="flex items-baseline text-small leading-[1.55] text-muted-foreground">
			<span className="truncate">{label}</span>
			<span className="ml-auto shrink-0 pl-2 tabular-nums text-foreground">
				{value}
			</span>
		</div>
	);
}
