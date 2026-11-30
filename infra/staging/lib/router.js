// Runs at CloudFront on each request for the apps, as a CloudFront Function. The API's paths never
// come here: CloudFront sends them to the load balancer.
//
// Both apps are single-page apps, so a path that isn't a built file loads that app's index.html.
// CloudFront's own error pages can't do this: they apply to the whole distribution, so they'd turn
// the API's real 403s and 404s into a web page. Started from Truman 3's app-router.js.

// biome-ignore lint/correctness/noUnusedVariables: CloudFront calls this.
function handler(event) {
  var request = event.request;
  var uri = request.uri;
  var last = uri.slice(uri.lastIndexOf("/") + 1);
  var isFile = last.indexOf(".") !== -1;

  if (uri === "/monitor") {
    return {
      statusCode: 301,
      statusDescription: "Moved Permanently",
      headers: { location: { value: "/monitor/" } },
    };
  }
  if (uri.startsWith("/monitor/")) {
    if (!isFile) request.uri = "/monitor/index.html";
    return request;
  }
  if (!isFile) request.uri = "/index.html";
  return request;
}
