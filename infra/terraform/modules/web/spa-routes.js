// CloudFront viewer-request function (cloudfront-js-2.0). Paths whose last segment has no dot are
// client-side routes, so they get index.html; /assets/app.js and /favicon.svg pass through.
// biome-ignore lint/correctness/noUnusedVariables: CloudFront calls the function named handler.
function handler(event) {
  const request = event.request;
  const lastSegment = request.uri.substring(request.uri.lastIndexOf("/") + 1);
  if (lastSegment.indexOf(".") === -1) {
    request.uri = "/index.html";
  }
  return request;
}
