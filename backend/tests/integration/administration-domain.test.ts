import { describe, expect, it } from "bun:test";
import { createTestFixture, testPassword } from "./helpers";
import {
	createDomain,
	listDomains,
	setAdministrationDomain,
	updateDomain,
} from "../../src/modules/domains/service";
import { createMember, createOrganization } from "../../src/modules/organizations/service";
import { findUserByEmail, mapUserRecord } from "../../src/modules/identity/repository";

describe("organization administration domains", () => {
	it("selects, replaces and clears ready domains without affecting other organizations", async () => {
		const { database, admin, invokeRpc } = await createTestFixture();
		const organization = await createOrganization(database, admin, "First");
		const otherOrganization = await createOrganization(database, admin, "Second");
		const first = await createDomain(database, admin, organization.id, "first.example.com");
		const second = await createDomain(database, admin, organization.id, "second.example.com");
		const other = await createDomain(database, admin, otherOrganization.id, "other.example.com");
		await updateDomain(database, admin, { orgId: first.orgId, id: first.id, ready: true });
		await updateDomain(database, admin, { orgId: second.orgId, id: second.id, ready: true });
		await updateDomain(database, admin, { orgId: other.orgId, id: other.id, ready: true });

		expect(
			(await listDomains(database, organization.id)).every(
				(domain) => !domain.administrationDomain,
			),
		).toBe(true);
		expect(
			(await invokeRpc("domains.setAdministration", { orgId: organization.id, domainId: first.id }))
				.body.error,
		).toBeUndefined();
		await setAdministrationDomain(database, admin, {
			orgId: otherOrganization.id,
			domainId: other.id,
		});
		await setAdministrationDomain(database, admin, { orgId: organization.id, domainId: second.id });
		expect(
			(await listDomains(database, organization.id))
				.filter((domain) => domain.administrationDomain)
				.map((domain) => domain.id),
		).toEqual([second.id]);
		expect((await listDomains(database, otherOrganization.id))[0].administrationDomain).toBe(true);
		await expect(
			database.execute({
				sql: "UPDATE domains SET administration_domain=1 WHERE id=?",
				args: [first.id],
			}),
		).rejects.toThrow();
		await setAdministrationDomain(database, admin, { orgId: organization.id, domainId: null });
		expect(
			(await listDomains(database, organization.id)).every(
				(domain) => !domain.administrationDomain,
			),
		).toBe(true);
	});

	it("enforces readiness, ownership, permissions, and the selected domain lifecycle", async () => {
		const { database, admin } = await createTestFixture();
		const organization = await createOrganization(database, admin, "First");
		const otherOrganization = await createOrganization(database, admin, "Second");
		const domain = await createDomain(database, admin, organization.id, "ready.example.com");
		const unready = await createDomain(database, admin, organization.id, "unready.example.com");
		const foreign = await createDomain(
			database,
			admin,
			otherOrganization.id,
			"foreign.example.com",
		);
		await updateDomain(database, admin, { orgId: organization.id, id: domain.id, ready: true });
		await setAdministrationDomain(database, admin, { orgId: organization.id, domainId: domain.id });
		await expect(
			setAdministrationDomain(database, admin, { orgId: organization.id, domainId: unready.id }),
		).rejects.toThrow("Only a ready domain");
		await expect(
			setAdministrationDomain(database, admin, { orgId: organization.id, domainId: foreign.id }),
		).rejects.toThrow("Domain not found");
		expect(
			(await listDomains(database, organization.id)).find((item) => item.id === domain.id)
				?.administrationDomain,
		).toBe(true);
		await expect(
			updateDomain(database, admin, { orgId: organization.id, id: domain.id, ready: false }),
		).rejects.toThrow("Clear or change");
		await expect(
			updateDomain(database, admin, { orgId: organization.id, id: domain.id }, true),
		).rejects.toThrow("Clear or change");

		await createMember(database, admin, {
			orgId: organization.id,
			name: "Member",
			email: "member@example.com",
			password: testPassword,
			role: "member",
		});
		const member = mapUserRecord((await findUserByEmail(database, "member@example.com"))!);
		await expect(
			setAdministrationDomain(database, member, { orgId: organization.id, domainId: null }),
		).rejects.toThrow("administrator access");
		await createMember(database, admin, {
			orgId: organization.id,
			name: "Admin",
			email: "orgadmin@example.com",
			password: testPassword,
			role: "admin",
		});
		const orgAdmin = mapUserRecord((await findUserByEmail(database, "orgadmin@example.com"))!);
		await setAdministrationDomain(database, orgAdmin, { orgId: organization.id, domainId: null });
		await updateDomain(database, admin, { orgId: organization.id, id: domain.id, ready: false });
		await updateDomain(database, admin, { orgId: organization.id, id: domain.id }, true);
	});
});
