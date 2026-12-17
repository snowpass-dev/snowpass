/**
 * ServiceNow Attachment API - GET operations
 */
import { request } from "undici";
import { logger, getErrorMessage } from "../../utils/index.js";
import { withAuthRetry } from "../../auth/index.js";

/**
 * Get attachment metadata by sys_id
 */
export async function getAttachmentMetadata(
	sysId: string,
	returnHeaders = false,
	instanceUrl?: string
) {
	try {
		const response: any = await withAuthRetry(instanceUrl, async ({ baseUrl, authHeaders }) => {
			const url = new URL(`/api/now/attachment/${sysId}`, baseUrl);
			return request(url.toString(), {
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

		const data = (await response.body.json()) as any;

		// Return the appropriate structure based on whether headers are requested
		if (returnHeaders) {
			return {
				result: data.result,
				headers: response.headers
			};
		} else {
			return data.result;
		}
	} catch (error) {
		logger.error("ServiceNow get attachment metadata request failed", {
			sysId,
			error: getErrorMessage(error)
		});
		throw error;
	}
}

/**
 * Get all attachments for a record
 *
 * @param tableName - The table name
 * @param recordSysId - The sys_id of the record
 * @param returnHeaders - Whether to return response headers
 * @returns The attachments metadata
 */
export async function getRecordAttachments(
	tableName: string,
	recordSysId: string,
	returnHeaders = false,
	instanceUrl?: string
) {
	try {
		const response: any = await withAuthRetry(instanceUrl, async ({ baseUrl, authHeaders }) => {
			const url = new URL(`/api/now/attachment`, baseUrl);
			url.searchParams.append(
				"sysparm_query",
				`table_name=${tableName}^table_sys_id=${recordSysId}`
			);
			return request(url.toString(), {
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

		const data = (await response.body.json()) as any;

		// Return the appropriate structure based on whether headers are requested
		if (returnHeaders) {
			return {
				result: data.result,
				headers: response.headers
			};
		} else {
			return data.result;
		}
	} catch (error) {
		logger.error("ServiceNow get record attachments request failed", {
			tableName,
			recordSysId,
			error: getErrorMessage(error)
		});
		throw error;
	}
}

/**
 * Download attachment file content
 *
 * @param sysId - The sys_id of the attachment
 * @returns The attachment file content as a Buffer
 */
export async function downloadAttachment(sysId: string, instanceUrl?: string) {
	try {
		const response: any = await withAuthRetry(instanceUrl, async ({ baseUrl, authHeaders }) => {
			const url = new URL(`/api/now/attachment/${sysId}/file`, baseUrl);
			return request(url.toString(), {
				method: "GET",
				headers: { ...authHeaders, Accept: "*/*" }
			});
		});

		if (response.statusCode >= 400) {
			throw new Error(`ServiceNow API error: ${response.statusCode}`);
		}

		// Get content type and file name from headers
		const contentType = response.headers.get("content-type") || "application/octet-stream";
		const contentDisposition = response.headers.get("content-disposition") || "";
		const filenameMatch = contentDisposition.match(/filename="([^"]+)"/);
		const filename = filenameMatch ? filenameMatch[1] : `attachment_${sysId}`;

		// Get the file content as a buffer
		const arrayBuffer = await response.body.arrayBuffer();
		const buffer = Buffer.from(arrayBuffer);

		// An attachment held for a security scan (or quarantined) comes back as
		// an HTML notice page with HTTP 200. Return that as an error, not as the
		// file, unless the attachment really is HTML.
		if (/^text\/html\b/i.test(contentType)) {
			const meta = await getAttachmentMetadata(sysId, false, instanceUrl).catch(() => null);
			const declared = String(
				(meta as { content_type?: unknown } | null)?.content_type ?? ""
			);
			if (!/^text\/html\b/i.test(declared)) {
				throw new Error(
					`attachment_unavailable: the instance returned an HTML page instead of ${declared || "the file"} for attachment ${sysId}. ` +
						`It is probably pending a security scan or quarantined; try again later or check it in the instance.`
				);
			}
		}

		return {
			buffer,
			contentType,
			filename,
			size: buffer.length
		};
	} catch (error) {
		logger.error("ServiceNow download attachment request failed", {
			sysId,
			error: getErrorMessage(error)
		});
		throw error;
	}
}
