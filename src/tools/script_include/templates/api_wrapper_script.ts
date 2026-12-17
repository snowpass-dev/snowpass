export function apiWrapperScript(script_name: string): string {
	return `/**
 * @class ${script_name}
 * @description A wrapper for a REST API to handle all communication and data formatting.
 */
var ${script_name} = Class.create();
${script_name}.prototype = {
    /**
     * @description The constructor for the API wrapper.
     * @param {string} apiKey - The API key required for authentication.
     */
    initialize: function(apiKey) {
        this.apiKey = apiKey;
        this.baseUrl = ''; // api base url
        
        // You can add other properties here, like headers
        // this.headers = { 'Accept': 'application/json', 'Content-Type': 'application/json' };
    },

    /**
     * @method callApi
     * @description Makes a call to a specific API endpoint.
     * @param {string} endpoint - The specific API path to call (e.g., '/users').
     * @param {string} [method='GET'] - The HTTP method to use (e.g., 'GET', 'POST').
     * @param {object} [requestBody] - The request body for POST/PUT methods.
     * @returns {object|null} The parsed JSON response, or null if an error occurred.
     */
    callApi: function(endpoint, method, requestBody) {
        method = method || 'GET';
        var finalUrl = this.baseUrl + endpoint;

        try {
            var request = new sn_ws.RESTMessageV2();
            request.setEndpoint(finalUrl);
            request.setHttpMethod(method);

            // Set the API key in the header or as a query parameter
            // Example: As a query parameter
            request.setQueryParameter('api_key', this.apiKey);
            
            // Example: As a header
            // request.setRequestHeader('Authorization', 'Bearer ' + this.apiKey);

            if (requestBody && (method === 'POST' || method === 'PUT')) {
                request.setRequestBody(JSON.stringify(requestBody));
            }

            var response = request.execute();
            var responseBody = response.getBody();
            var httpStatus = response.getStatusCode();
            
            if (httpStatus >= 200 && httpStatus < 300) {
                return JSON.parse(responseBody);
            } else {
                gs.error(this.type + ': API call failed. Status: ' + httpStatus + ', Body: ' + responseBody);
                return null;
            }
        } catch (ex) {
            var message = ex.getMessage();
            gs.error(this.type + ': Exception caught during API call: ' + message);
            return null;
        }
    },

    /**
     * @method getExampleData
     * @description An example public method to get data from a specific endpoint.
     * @returns {object|null} The data from the API.
     */
    getExampleData: function() {
        var endpoint = '/data/example';
        return this.callApi(endpoint);
    },

    type: '${script_name}'
};`;
}
