export function ajaxProcessorScript(script_name: string): string {
	return `var ${script_name} = Class.create();
${script_name}.prototype = Object.extendsObject(AbstractAjaxProcessor, {

    process: function() {
        // You can add more parameters as needed
        var param_name = this.getParameter('sysparm_name');
        var param_value = this.getParameter('sysparm_value');

        // Route to a function based on 'sysparm_name'
        if (param_name == 'example_function') {
            return this._exampleFunction(param_value);
        }
    },

    _exampleFunction: function(value) {
        // Your logic here
        // For example, returning a simple string
        return "Processed value: " + value;
    },

    getter: function() {
        var gr = new GlideRecord("sys_user");
        gr.addQuery('', '');
        gr.query();

		var result = [];
		// process your result
		while (gr.next()) {
			result.push(gr);
		}

        return gr;
    },

    type: '${script_name}'
});`;
}
