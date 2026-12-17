/**
 * App Creator service unit tests
 * Covers performAppCreatorAction (create_table, add_columns, add_acls,
 * create_menu_modules), polling of progress workers, and the automatic
 * menu-module flow after table creation.
 *
 * The HTTP boundary (undici request + withAuthRetry -> AuthService) is mocked
 * the same way as src/services/table/tableGet.test.ts.
 */
import { describe, it, expect, beforeEach, vi, Mock } from "vitest";
import { AuthService } from "../../auth/index.js";

// Mock undici
vi.mock("undici", () => ({
	request: vi.fn()
}));

// Mock the config module
vi.mock("../../config/index.js", () => ({
	SNOWPASS_CONFIG: {
		baseUrl: "https://test.service-now.com",
		username: "test_user",
		password: "test_password",
		auth: {
			type: "basic",
			clientId: undefined,
			clientSecret: undefined,
			accessToken: undefined,
			refreshToken: undefined,
			browserServerPort: "9999"
		}
	}
}));

// Import after mocks are set up
import { request } from "undici";
import {
	performAppCreatorAction,
	createMenuModulesForTables,
	AppCreatorParams
} from "./appcreator.js";

const SCOPE_SYS_ID = "scope_sys_id_123";

/**
 * Helper to create mock undici response
 */
function createMockResponse(options: {
	statusCode?: number;
	body?: unknown;
	headers?: Record<string, string>;
}) {
	const { statusCode = 200, body = { result: [] }, headers = {} } = options;
	return {
		statusCode,
		headers: {
			"content-type": "application/json",
			...headers
		},
		body: {
			json: vi.fn().mockResolvedValue(body)
		}
	};
}

/** Parse the JSON body sent to the Nth undici request call */
function sentBody(callIndex: number): any {
	return JSON.parse((request as Mock).mock.calls[callIndex][1].body);
}

/** URL string used in the Nth undici request call */
function calledUrl(callIndex: number): string {
	return (request as Mock).mock.calls[callIndex][0];
}

describe("appcreator service", () => {
	beforeEach(() => {
		AuthService.resetInstance();
		vi.clearAllMocks();
	});

	describe("input validation", () => {
		it("should throw when appScopeSysId is missing", async () => {
			await expect(
				performAppCreatorAction({ action: "create_table" } as AppCreatorParams)
			).rejects.toThrow("Missing appScopeSysId");
			expect(request).not.toHaveBeenCalled();
		});

		it("should throw when appScopeSysId is blank whitespace", async () => {
			await expect(
				performAppCreatorAction({
					action: "add_columns",
					appScopeSysId: "   ",
					table: "t1",
					addColumns: { columns: [{ name: "f", type: "string" }] }
				})
			).rejects.toThrow("Missing appScopeSysId. Provide it explicitly in the request.");
			expect(request).not.toHaveBeenCalled();
		});

		it("should throw when create param missing for create_table action", async () => {
			await expect(
				performAppCreatorAction({ action: "create_table", appScopeSysId: SCOPE_SYS_ID })
			).rejects.toThrow("create parameter is required for create_table action");
			expect(request).not.toHaveBeenCalled();
		});

		it("should throw when table name exceeds 80 characters", async () => {
			await expect(
				performAppCreatorAction({
					action: "create_table",
					appScopeSysId: SCOPE_SYS_ID,
					create: { name: "a".repeat(81), label: "Too long" },
					createMenuModules: false
				})
			).rejects.toThrow(/Table name exceeds 80 characters: 81/);
			expect(request).not.toHaveBeenCalled();
		});

		it("should throw when table param missing for add_columns action", async () => {
			await expect(
				performAppCreatorAction({
					action: "add_columns",
					appScopeSysId: SCOPE_SYS_ID,
					addColumns: { columns: [{ name: "f", type: "string" }] }
				})
			).rejects.toThrow("table parameter is required for add_columns action");
			expect(request).not.toHaveBeenCalled();
		});

		it("should throw when addColumns param missing for add_columns action", async () => {
			await expect(
				performAppCreatorAction({
					action: "add_columns",
					appScopeSysId: SCOPE_SYS_ID,
					table: "t1"
				})
			).rejects.toThrow("addColumns parameter is required for add_columns action");
			expect(request).not.toHaveBeenCalled();
		});

		it("should throw when columns array empty for add_columns action", async () => {
			await expect(
				performAppCreatorAction({
					action: "add_columns",
					appScopeSysId: SCOPE_SYS_ID,
					table: "t1",
					addColumns: { columns: [] }
				})
			).rejects.toThrow("add_columns requires at least one column");
			expect(request).not.toHaveBeenCalled();
		});

		it("should throw when a column lacks name or type for add_columns action", async () => {
			await expect(
				performAppCreatorAction({
					action: "add_columns",
					appScopeSysId: SCOPE_SYS_ID,
					table: "t1",
					addColumns: { columns: [{ name: "f" }] } as any
				})
			).rejects.toThrow("Each column must include name and type");
			expect(request).not.toHaveBeenCalled();
		});

		it("should throw when table param missing for add_acls action", async () => {
			await expect(
				performAppCreatorAction({
					action: "add_acls",
					appScopeSysId: SCOPE_SYS_ID,
					addAcls: {
						accessControls: [
							{ roleSysId: "r1", permissions: { read: true, write: false, delete: false, create: false } }
						]
					}
				})
			).rejects.toThrow("table parameter is required for add_acls action");
			expect(request).not.toHaveBeenCalled();
		});

		it("should throw when addAcls param missing for add_acls action", async () => {
			await expect(
				performAppCreatorAction({
					action: "add_acls",
					appScopeSysId: SCOPE_SYS_ID,
					table: "t1"
				})
			).rejects.toThrow("addAcls parameter is required for add_acls action");
			expect(request).not.toHaveBeenCalled();
		});

		it("should throw when accessControls array empty for add_acls action", async () => {
			await expect(
				performAppCreatorAction({
					action: "add_acls",
					appScopeSysId: SCOPE_SYS_ID,
					table: "t1",
					addAcls: { accessControls: [] }
				})
			).rejects.toThrow("add_acls requires at least one access control");
			expect(request).not.toHaveBeenCalled();
		});

		it("should throw when createMenuModulesParams missing for create_menu_modules action", async () => {
			await expect(
				performAppCreatorAction({
					action: "create_menu_modules",
					appScopeSysId: SCOPE_SYS_ID
				})
			).rejects.toThrow("createMenuModulesParams is required for create_menu_modules action");
			expect(request).not.toHaveBeenCalled();
		});

		it("should throw for unsupported action", async () => {
			await expect(
				performAppCreatorAction({
					action: "bad_action",
					appScopeSysId: SCOPE_SYS_ID
				} as any)
			).rejects.toThrow("Unsupported action: bad_action");
			expect(request).not.toHaveBeenCalled();
		});
	});

	describe("create_table", () => {
		it("should POST sanitized params to the tables endpoint without waiting", async () => {
			(request as Mock)
				.mockResolvedValueOnce(createMockResponse({ body: { result: "worker_1" } }))
				// auto menu-modules flow: scope record lookup + menu creation POST
				.mockResolvedValueOnce(
					createMockResponse({ body: { result: { name: "Library Management" } } })
				)
				.mockResolvedValueOnce(createMockResponse({ body: { result: [{ name: "module" }] } }));

			const result = await performAppCreatorAction({
				action: "create_table",
				appScopeSysId: SCOPE_SYS_ID,
				create: {
					name: "to_do",
					label: "To Do",
					columns: [
						{ name: "my_field", type: "string" },
						{
							name: "status",
							type: "choice",
							choices: [
								{ label: "New", value: "new" },
								{ label: "Done", value: "done" }
							]
						},
						{ name: "ref_field", type: "reference", reference: undefined } as any
					]
				}
			});

			// First call: table creation POST
			expect(calledUrl(0)).toContain("/api/now/appcreator/tables");
			expect(calledUrl(0)).toContain(`sysparm_transaction_scope=${SCOPE_SYS_ID}`);
			const requestOptions = (request as Mock).mock.calls[0][1];
			expect(requestOptions.method).toBe("POST");
			expect(requestOptions.headers["Content-Type"]).toBe("application/json");

			const body = sentBody(0);
			expect(body.name).toBe("to_do");
			expect(body.label).toBe("To Do");
			// defaults applied
			expect(body.is_extendable).toBe(false);
			expect(body.domain_separate).toBe(false);
			// derived column label + pruned nullish reference key
			expect(body.columns[0].label).toBe("My Field");
			expect(body.columns[1].choices).toHaveLength(2);
			expect(body.columns[2]).not.toHaveProperty("reference");

			// Menu modules were created automatically with the resolved app name
			expect(calledUrl(1)).toContain("/api/now/table/sys_scope/" + SCOPE_SYS_ID);
			expect(calledUrl(1)).toContain("sysparm_fields=name");
			expect(calledUrl(2)).toContain("/api/now/appcreator/userinterface/classic");
			expect(sentBody(2)).toEqual({
				name: "Library Management",
				tables: ["to_do"],
				roles: []
			});

			expect(result).toMatchObject({ result: "worker_1" });
			expect((result as any).menuModules).toBeDefined();
		});

		it("should fall back to 'Application' when scope record fetch fails during menu module flow", async () => {
			(request as Mock)
				.mockResolvedValueOnce(createMockResponse({ body: { result: "worker_1" } }))
				.mockRejectedValueOnce(new Error("scope lookup failed"))
				.mockResolvedValueOnce(createMockResponse({ body: { result: [{ name: "module" }] } }));

			const result = await performAppCreatorAction({
				action: "create_table",
				appScopeSysId: SCOPE_SYS_ID,
				create: { name: "to_do", label: "To Do" }
			});

			expect(sentBody(2).name).toBe("Application");
			expect((result as any).menuModules).toBeDefined();
		});

		it("should attach menuModulesError when automatic menu module creation fails", async () => {
			(request as Mock)
				.mockResolvedValueOnce(createMockResponse({ body: { result: "worker_1" } }))
				.mockResolvedValueOnce(
					createMockResponse({ body: { result: { name: "Library Management" } } })
				)
				.mockResolvedValueOnce(
					createMockResponse({ statusCode: 500, body: { error: { message: "boom" } } })
				);

			const result = await performAppCreatorAction({
				action: "create_table",
				appScopeSysId: SCOPE_SYS_ID,
				create: { name: "to_do", label: "To Do" }
			});

			expect((result as any).menuModulesError).toContain("ServiceNow API error: 500");
			expect((result as any).menuModules).toBeUndefined();
		});

		it("should skip menu modules when createMenuModules is false", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ body: { result: "worker_1" } })
			);

			const result = await performAppCreatorAction({
				action: "create_table",
				appScopeSysId: SCOPE_SYS_ID,
				create: { name: "to_do", label: "To Do" },
				createMenuModules: false
			});

			expect(request).toHaveBeenCalledTimes(1);
			expect(result).toEqual({ result: "worker_1" });
		});

		it("should truncate labels longer than 80 chars", async () => {
			(request as Mock)
				.mockResolvedValueOnce(createMockResponse({ body: { result: "worker_1" } }))
				.mockResolvedValueOnce(
					createMockResponse({ body: { result: { name: "App" } } })
				)
				.mockResolvedValueOnce(createMockResponse({ body: { result: [] } }));

			await performAppCreatorAction({
				action: "create_table",
				appScopeSysId: SCOPE_SYS_ID,
				create: { name: "to_do", label: "L".repeat(120) }
			});

			expect(sentBody(0).label).toHaveLength(80);
		});
	});

	describe("add_columns", () => {
		it("should POST columns to the table columns endpoint", async () => {
			(request as Mock)
				.mockResolvedValueOnce(createMockResponse({ body: { result: "worker_2" } }))
				.mockResolvedValueOnce(
					createMockResponse({ body: { result: { state: "complete", percent_complete: 100 } } })
				);

			const result = await performAppCreatorAction({
				action: "add_columns",
				appScopeSysId: SCOPE_SYS_ID,
				table: "x_snc_demo_to_do",
				addColumns: {
					columns: [
						{ name: "priority", type: "choice", choices: [{ label: "High", value: "high" }] },
						{ name: "due_date", type: "glide_date" }
					]
				},
				waitForCompletion: true,
				pollEveryMs: 500,
				timeoutMs: 5000,
				createMenuModules: false
			});

			expect(calledUrl(0)).toContain("/api/now/appcreator/tables/x_snc_demo_to_do/columns");
			expect(calledUrl(0)).toContain(`sysparm_transaction_scope=${SCOPE_SYS_ID}`);
			expect((request as Mock).mock.calls[0][1].method).toBe("POST");

			// Polling hit the progress worker record
			expect(calledUrl(1)).toContain("/api/now/table/sys_progress_worker/worker_2");
			expect(result).toEqual({
				result: { state: "complete", percent_complete: 100 }
			});
		});

		it("should poll pending then complete with fake timers", async () => {
			(request as Mock)
				.mockResolvedValueOnce(createMockResponse({ body: { result: "worker_3" } }))
				.mockResolvedValueOnce(
					createMockResponse({ body: { result: { state: "pending", percent_complete: 40 } } })
				)
				.mockResolvedValue(
					createMockResponse({ body: { result: { state: "complete", percent_complete: 100 } } })
				);

			vi.useFakeTimers();
			try {
				const promise = performAppCreatorAction({
					action: "add_columns",
					appScopeSysId: SCOPE_SYS_ID,
					table: "t1",
					addColumns: { columns: [{ name: "f", type: "string" }] },
					waitForCompletion: true,
					pollEveryMs: 500,
					timeoutMs: 10000,
					createMenuModules: false
				});

				await vi.advanceTimersByTimeAsync(2000);
				const result = await promise;

				expect(result).toEqual({
					result: { state: "complete", percent_complete: 100 }
				});
				// POST + 2 polls
				expect(request).toHaveBeenCalledTimes(3);
			} finally {
				vi.useRealTimers();
			}
		});

		it("should return immediately when worker reports error state", async () => {
			(request as Mock)
				.mockResolvedValueOnce(createMockResponse({ body: { result: "worker_4" } }))
				.mockResolvedValueOnce(
					createMockResponse({
						body: { result: { state: "error", error: "column conflict" } }
					})
				);

			const result = await performAppCreatorAction({
				action: "add_columns",
				appScopeSysId: SCOPE_SYS_ID,
				table: "t1",
				addColumns: { columns: [{ name: "f", type: "string" }] },
				waitForCompletion: true,
				pollEveryMs: 500,
				timeoutMs: 30000,
				createMenuModules: false
			});

			expect(result).toEqual({
				result: { state: "error", error: "column conflict" }
			});
			expect(request).toHaveBeenCalledTimes(2);
		});

		it("should throw a timeout error when the worker never completes", async () => {
			(request as Mock)
				.mockResolvedValueOnce(createMockResponse({ body: { result: "worker_5" } }))
				.mockResolvedValue(
					createMockResponse({ body: { result: { state: "pending", percent_complete: 10 } } })
				);

			vi.useFakeTimers();
			try {
				const promise = performAppCreatorAction({
					action: "add_columns",
					appScopeSysId: SCOPE_SYS_ID,
					table: "t1",
					addColumns: { columns: [{ name: "f", type: "string" }] },
					waitForCompletion: true,
					pollEveryMs: 500,
					timeoutMs: 5000,
					createMenuModules: false
				});

				const expectation = expect(promise).rejects.toThrow(
					/Timeout waiting for progress worker worker_5/
				);
				await vi.advanceTimersByTimeAsync(20000);
				await expectation;
			} finally {
				vi.useRealTimers();
			}
		});

		it("should propagate polling HTTP failures", async () => {
			(request as Mock)
				.mockResolvedValueOnce(createMockResponse({ body: { result: "worker_6" } }))
				.mockRejectedValueOnce(new Error("network down"));

			await expect(
				performAppCreatorAction({
					action: "add_columns",
					appScopeSysId: SCOPE_SYS_ID,
					table: "t1",
					addColumns: { columns: [{ name: "f", type: "string" }] },
					waitForCompletion: true,
					pollEveryMs: 500,
					timeoutMs: 30000,
					createMenuModules: false
				})
			).rejects.toThrow("network down");
		});

		it("should not poll when waitForCompletion is false", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ body: { result: "worker_7" } })
			);

			const result = await performAppCreatorAction({
				action: "add_columns",
				appScopeSysId: SCOPE_SYS_ID,
				table: "t1",
				addColumns: { columns: [{ name: "f", type: "string" }] },
				waitForCompletion: false,
				createMenuModules: false
			});

			expect(result).toEqual({ result: "worker_7" });
			expect(request).toHaveBeenCalledTimes(1);
		});
	});

	describe("add_acls", () => {
		it("should POST ACLs and return immediately even when waitForCompletion is true", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					body: { result: [{ sys_id: "acl1" }, { sys_id: "acl2" }] }
				})
			);

			const result = await performAppCreatorAction({
				action: "add_acls",
				appScopeSysId: SCOPE_SYS_ID,
				table: "x_snc_demo_to_do",
				addAcls: {
					accessControls: [
						{
							roleSysId: "role_sys_1",
							permissions: { read: true, write: true, delete: false, create: true }
						},
						{ roleSysId: "role_sys_2", permissions: undefined as any }
					]
				},
				waitForCompletion: true
			});

			expect(calledUrl(0)).toContain("/api/now/appcreator/tables/x_snc_demo_to_do/acls");
			expect(calledUrl(0)).toContain(`sysparm_transaction_scope=${SCOPE_SYS_ID}`);

			const body = sentBody(0);
			expect(body.accessControls[0]).toEqual({
				roleSysId: "role_sys_1",
				permissions: { read: true, write: true, delete: false, create: true }
			});
			// missing permissions default to read-only
			expect(body.accessControls[1].permissions).toEqual({
				read: true,
				write: false,
				delete: false,
				create: false
			});

			// ACLs return immediately - no polling calls
			expect(request).toHaveBeenCalledTimes(1);
			expect(result).toEqual({ result: [{ sys_id: "acl1" }, { sys_id: "acl2" }] });
		});
	});

	describe("create_menu_modules", () => {
		it("should delegate to createMenuModulesForTables and return immediately", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ body: { result: [{ name: "To Do" }] } })
			);

			const result = await performAppCreatorAction({
				action: "create_menu_modules",
				appScopeSysId: SCOPE_SYS_ID,
				createMenuModulesParams: {
					name: "To Do",
					tables: ["x_snc_demo_to_do"]
				}
			});

			expect(calledUrl(0)).toContain("/api/now/appcreator/userinterface/classic");
			expect(calledUrl(0)).toContain(`sysparm_transaction_scope=${SCOPE_SYS_ID}`);
			expect(sentBody(0)).toEqual({ name: "To Do", tables: ["x_snc_demo_to_do"] });
			expect(result).toEqual({ result: [{ name: "To Do" }] });
			expect(request).toHaveBeenCalledTimes(1);
		});
	});

	describe("createMenuModulesForTables (direct)", () => {
		it("should prune undefined roles from the request body", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ body: { result: [] } })
			);

			await createMenuModulesForTables(
				{ name: "My Modules", tables: ["t1", "t2"] },
				SCOPE_SYS_ID
			);

			const body = sentBody(0);
			expect(body).toEqual({ name: "My Modules", tables: ["t1", "t2"] });
			expect(body).not.toHaveProperty("roles");
		});

		it("should omit transaction scope when no appScopeSysId given", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({ body: { result: [] } })
			);

			await createMenuModulesForTables({ name: "My Modules", tables: ["t1"], roles: ["admin"] });

			expect(calledUrl(0)).not.toContain("sysparm_transaction_scope");
			expect(sentBody(0)).toEqual({ name: "My Modules", tables: ["t1"], roles: ["admin"] });
		});

		it("should throw on non-2xx status codes", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					statusCode: 403,
					body: { error: { message: "Insufficient rights" } }
				})
			);

			await expect(
				createMenuModulesForTables({ name: "My Modules", tables: ["t1"] }, SCOPE_SYS_ID)
			).rejects.toThrow("ServiceNow API error: 403");
		});
	});

	describe("API error handling", () => {
		it("should surface ServiceNow API errors from table creation", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					statusCode: 400,
					body: { error: { message: "Invalid table definition" } }
				})
			);

			await expect(
				performAppCreatorAction({
					action: "create_table",
					appScopeSysId: SCOPE_SYS_ID,
					create: { name: "to_do", label: "To Do" },
					createMenuModules: false
				})
			).rejects.toThrow('ServiceNow API error: 400 - {"error":{"message":"Invalid table definition"}}');
		});

		it("should surface ServiceNow API errors from ACL creation", async () => {
			(request as Mock).mockResolvedValueOnce(
				createMockResponse({
					statusCode: 403,
					body: { error: { message: "Insufficient rights" } }
				})
			);

			await expect(
				performAppCreatorAction({
					action: "add_acls",
					appScopeSysId: SCOPE_SYS_ID,
					table: "t1",
					addAcls: {
						accessControls: [
							{
								roleSysId: "r1",
								permissions: { read: true, write: false, delete: false, create: false }
							}
						]
					}
				})
			).rejects.toThrow("ServiceNow API error: 403");
		});

		it("should surface network failures from table creation", async () => {
			(request as Mock).mockRejectedValueOnce(new Error("ECONNREFUSED"));

			await expect(
				performAppCreatorAction({
					action: "add_columns",
					appScopeSysId: SCOPE_SYS_ID,
					table: "t1",
					addColumns: { columns: [{ name: "f", type: "string" }] },
					createMenuModules: false
				})
			).rejects.toThrow("ECONNREFUSED");
		});
	});
});
