/**
 * Security Tools Index
 * The toolset: its metadata and its tools, in listing order
 */
import type { Toolset } from "../../toolsets/types.js";
import { getTableAclsEntry } from "./getTableAcls.js";
import { getSecurityInfoEntry } from "./getSecurityInfo.js";
import { createTableAclEntry } from "./createTableAcl.js";

export const securityToolset: Toolset = {
	id: "security",
	description: "ACLs and security information",
	defaultEnabled: true,
	tools: [getTableAclsEntry, getSecurityInfoEntry, createTableAclEntry]
};
