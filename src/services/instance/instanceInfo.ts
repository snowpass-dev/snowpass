/**
 * Instance-info service — the single batched `sys_properties` read behind
 * the `get_instance_info` tool.
 */
import { requestJson } from "../../utils/jsonRequest.js";
import { withAuthRetry } from "../../auth/index.js";

/**
 * The properties, fetched in ONE batched request.
 *
 * Names are the ones ServiceNow actually stores. There is no `glide.buildname`,
 * `glide.buildtag` or `glide.builddate` — the build pair is `glide.buildtag.last`
 * and `glide.builddate.last`, and `nameIN` is an exact match, so the un-suffixed
 * spellings resolve to nothing. Verified against three dev instances.
 */
export const INSTANCE_PROPERTY_NAMES = [
	"instance_name",
	"instance_id",
	"glide.buildtag.last",
	"glide.builddate.last",
	"sn_appclient.instance_type",
	"glide.sys.schedulers",
	"glide.sg.deeplink.instance_domain",
	"com.glide.embedded_help.version",
	"glide.war",
	"glide.war.assigned"
] as const;

/** Raw property values as read from the instance (null when absent). */
export interface InstanceProperties {
	/** `instance_name` — the instance's display name. */
	instanceName: string | null;
	/** `instance_id` — the instance's sys_id-shaped identifier. */
	instanceId: string | null;
	/** `glide.builddate.last` — the build's date string. */
	buildDate: string | null;
	/** `glide.buildtag.last` — full build tag, carries the patch suffix. */
	buildTag: string | null;
	/** `sn_appclient.instance_type` — e.g. "demonstration" on a dev instance. */
	instanceType: string | null;
	/** `glide.sys.schedulers` — scheduler count, stored as a string. */
	schedulers: string | null;
	/** `glide.sg.deeplink.instance_domain` — e.g. "service-now.com". */
	instanceDomain: string | null;
	/**
	 * `com.glide.embedded_help.version` — the embedded-help content version.
	 *
	 * NOT a release-family source: it matches the build tag's family token on
	 * some instances and diverges on others. Reported as its own value; the
	 * caller decides what it means.
	 */
	helpVersion: string | null;
	/** `glide.war` — the currently active WAR filename. Comparison input only. */
	war: string | null;
	/**
	 * `glide.war.assigned` — the assigned WAR filename. Comparison input only.
	 * ServiceNow writes this first, then `glide.war`, when activating an upgrade.
	 */
	warAssigned: string | null;
}

/**
 * Fetch the instance's identifying properties in ONE round-trip: a single
 * batched `sys_properties` query (`nameIN…`) over `INSTANCE_PROPERTY_NAMES`.
 *
 * @param instanceUrl - Origin URL of the target instance
 * @returns The property values; null for any the instance did not return
 */
export async function fetchInstanceProperties(instanceUrl: string): Promise<InstanceProperties> {
	const response = await withAuthRetry(instanceUrl, async ({ baseUrl, authHeaders }) => {
		const url = new URL("/api/now/table/sys_properties", baseUrl);
		url.searchParams.set("sysparm_query", `nameIN${INSTANCE_PROPERTY_NAMES.join(",")}`);
		url.searchParams.set("sysparm_fields", "name,value");
		url.searchParams.set("sysparm_limit", String(INSTANCE_PROPERTY_NAMES.length));
		return requestJson(url.toString(), {
			method: "GET",
			headers: {
				Accept: "application/json",
				...authHeaders
			}
		});
	});

	if (response.statusCode >= 400) {
		throw new Error(`ServiceNow API error: ${response.statusCode}`);
	}

	const rows = (
		(await response.body.json()) as {
			result?: Array<{ name?: unknown; value?: unknown }>;
		}
	).result;

	// `name` → `value`, tolerating any row order and skipping malformed rows.
	const values = new Map<string, string>();
	for (const row of rows ?? []) {
		if (row && typeof row.name === "string" && typeof row.value === "string") {
			values.set(row.name, row.value);
		}
	}

	return {
		instanceName: values.get("instance_name") ?? null,
		instanceId: values.get("instance_id") ?? null,
		buildDate: values.get("glide.builddate.last") ?? null,
		buildTag: values.get("glide.buildtag.last") ?? null,
		instanceType: values.get("sn_appclient.instance_type") ?? null,
		schedulers: values.get("glide.sys.schedulers") ?? null,
		instanceDomain: values.get("glide.sg.deeplink.instance_domain") ?? null,
		helpVersion: values.get("com.glide.embedded_help.version") ?? null,
		war: values.get("glide.war") ?? null,
		warAssigned: values.get("glide.war.assigned") ?? null
	};
}
