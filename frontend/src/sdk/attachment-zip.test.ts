import { expect, test } from "bun:test";
import { nameZipEntries } from "./attachment-zip";

test("keeps ZIP names flat, unique on case-insensitive systems, and safe to extract", () => {
	expect(
		nameZipEntries([
			"../../report.pdf",
			"Report.pdf",
			"report.pdf",
			"report (2).pdf",
			"nested\\image.png",
			"CON.txt",
			"..",
		]),
	).toEqual([
		"_.._report.pdf",
		"Report.pdf",
		"report (2).pdf",
		"report (2) (2).pdf",
		"nested_image.png",
		"_CON.txt",
		"attachment",
	]);
});
