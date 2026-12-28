import { useSettings } from "@/lib/settings";
import { SettingsRow } from "./settings-row";
import { SettingsSelect } from "./settings-select";

const durations = [0.25, 0.5, 1, 2, 4, 8, 12, 24].map((hours) => ({
	value: String(hours),
	label: hours < 1 ? `${hours * 60} min` : `${hours} h`,
}));

export function BackgroundTaskSettings() {
	const { settings, updateSettings } = useSettings();
	return (
		<>
			<SettingsRow
				title="Background task warning"
				description="Turn the sidebar indicator amber when a Claude task runs this long."
			>
				<SettingsSelect
					ariaLabel="Background task warning"
					options={durations}
					value={String(settings.backgroundWarningHours)}
					onChange={(value) =>
						void updateSettings({ backgroundWarningHours: Number(value) })
					}
				/>
			</SettingsRow>
			<SettingsRow
				title="Background task reminder"
				description="Show a reminder without stopping the task. Desktop alerts follow your notification preferences."
			>
				<SettingsSelect
					ariaLabel="Background task reminder"
					options={durations}
					value={String(settings.backgroundAlertHours)}
					onChange={(value) =>
						void updateSettings({ backgroundAlertHours: Number(value) })
					}
				/>
			</SettingsRow>
		</>
	);
}
