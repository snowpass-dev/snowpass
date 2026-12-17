export function basicScript(script_name: string): string {
	return `var ${script_name} = Class.create();
${script_name}.prototype = {
    initialize: function() {
    },

    // Add your utility functions here
    utilityFunction: function(param1, param2) {
        var result;

        // your code here

        // return result;
    },

    type: '${script_name}'
};`;
}
