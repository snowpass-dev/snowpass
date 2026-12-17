/**
 * ServiceNow API Services - Main index file
 * Exports all API methods from the table, attachment, template, appcreator, instance, user, scripting and telemetry modules
 */

// Export all table API methods
export * from "./table/index.js";

// Export all attachment API methods
export * from "./attachment/index.js";

// Export all template API methods
export * from "./template/index.js";

// Export all app creator API methods
export * from "./appcreator/index.js";

// Export all generic identity (user) API methods
export * from "./user/index.js";

// Export instance-info (batched sys_properties) API methods
export * from "./instance/index.js";

// Export all scripting API methods
export * from "./scripting/index.js";
