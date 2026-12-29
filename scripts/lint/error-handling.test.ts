import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const fixtureDirectory = mkdtempSync(join(tmpdir(), "flaremail-lint-"));
const configPath = join(fixtureDirectory, "oxlint.json");
const pluginPath = resolve(import.meta.dir, "error-handling.js");

writeFileSync(
	configPath,
	JSON.stringify({
		jsPlugins: [{ name: "error-handling", specifier: pluginPath }],
		rules: {
			"error-handling/handle-caught-error": "error",
			"error-handling/no-promise-catch": "error",
		},
	}),
);

afterAll(() => rmSync(fixtureDirectory, { recursive: true, force: true }));

function runLint(source: string, extension: "ts" | "svelte") {
	const fixturePath = join(fixtureDirectory, `fixture.${extension}`);
	const content = extension === "svelte" ? `<script lang="ts">${source}</script>` : source;
	writeFileSync(fixturePath, content);
	const result = Bun.spawnSync(["bun", "oxlint", "--config", configPath, fixturePath]);
	return { exitCode: result.exitCode, output: result.stdout.toString() + result.stderr.toString() };
}

describe.each(["ts", "svelte"] as const)("error handling in %s", (extension) => {
	test.each([
		["try {} catch {}", "Capture the caught error"],
		["try {} catch (error) {}", "Use the caught error"],
		["try {} catch (_error) {}", "Use the caught error"],
		["try {} catch (error) { void error; }", "Use the caught error"],
		[
			"try {} catch (error) { function inner(error: unknown) { console.log(error); } inner(1); }",
			"Use the caught error",
		],
		["Promise.reject(1).catch(() => null);", "use await and try/catch"],
		["Promise.reject(1)['catch'](() => null);", "use await and try/catch"],
		["Promise.reject(1)?.catch(() => null);", "use await and try/catch"],
	])("reports %s", (source, message) => {
		const result = runLint(source, extension);
		expect(result.exitCode).not.toBe(0);
		expect(result.output).toContain(message);
	});

	test("allows handling, rethrowing, and nested caught errors", () => {
		const source = `try { throw new Error(); } catch (error) {
			console.error(error);
			try { throw new Error(); } catch (nestedError) { throw nestedError; }
		}`;
		expect(runLint(source, extension).exitCode).toBe(0);
	});
});

test("leaves Svelte template references alone", () => {
	const fixturePath = join(fixtureDirectory, "template.svelte");
	writeFileSync(
		fixturePath,
		`<script lang="ts">function handleClick() {}</script><button onclick={handleClick}>Click</button>`,
	);
	const result = Bun.spawnSync(["bun", "oxlint", "--config", configPath, fixturePath]);
	expect(result.exitCode).toBe(0);
});
