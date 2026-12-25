import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { RenderedMessage } from "./shared";
import { ChatSystemMessage, isHiddenSystemText } from "./system-message";

function systemMessage(texts: string[]): RenderedMessage {
	return {
		id: "sys-1",
		role: "system",
		content: texts.map((text, index) => ({
			type: "text",
			id: `sys-1:${index}`,
			text,
		})),
	} as unknown as RenderedMessage;
}

afterEach(cleanup);

describe("ChatSystemMessage", () => {
	it("hides historical raw background_tasks_changed rows", () => {
		const { container } = render(
			<ChatSystemMessage
				message={systemMessage(["System: background_tasks_changed"])}
			/>,
		);
		expect(container.innerHTML).toBe("");
		expect(isHiddenSystemText("System: background_tasks_changed")).toBe(true);
	});

	it("still renders other system rows", () => {
		render(<ChatSystemMessage message={systemMessage(["System: compact"])} />);
		expect(screen.getByText("System: compact")).toBeTruthy();
	});
});
