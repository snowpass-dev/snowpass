export function overrideUtilScript(script_name: string): string {
	return `// This script extends and overrides the OOTB '${script_name}SNC'.
// Add your custom logic here.

var ${script_name}SNC = Class.create();
${script_name}SNC.prototype = Object.extendsObject(${script_name}SNC, {

    initialize: function() {
        // Call the parent initialize function
        ${script_name}SNC.prototype.initialize.apply(this, arguments);
    },

    // Override a method from the original script
    // exampleMethod: function() {
    //     // Add your custom logic before or after calling the parent
    //     gs.log('Custom logic before parent method');
    //     var parentResult = ${script_name}SNC.prototype.exampleMethod.apply(this, arguments);
    //     gs.log('Custom logic after parent method');
    //     return parentResult;
    // },

    type: '${script_name}'
});`;
}
