export function overrideUtilSncScript(script_name: string): string {
	return `// IMPORTANT: Paste the original script content for '${script_name}' here.
// This script should be the Out-of-the-Box script you intend to override.

var ${script_name} = Class.create();
${script_name}.prototype = {
    initialize: function() {
        // Original initialize function
		// Initialize the constants
		// Initialize properties, etc.
    },

    // ... original methods ...

    type: '${script_name}SNC'
};`;
}
