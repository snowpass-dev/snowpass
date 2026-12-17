export function constantsScript(script_name: string): string {
	return `var ${script_name} = Class.create();
${script_name}.prototype = {
    initialize: function() {
    },

    // Define your constants here
    CONSTANTS: {
        // EXAMPLE_KEY: "EXAMPLE_VALUE",
    },

    get: function(key) {
        return this.CONSTANTS[key];
    },

    type: '${script_name}'
};`;
}
