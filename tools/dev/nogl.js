// The app on a device without WebGL.
const head = "<he" + "ad>";
fetch("/").then((r) => r.text()).then((t) => {
  history.replaceState(null, "", "/" + location.hash);
  document.open();
  document.write(t.replace(head, head + `<script>{const g=HTMLCanvasElement.prototype.getContext;HTMLCanvasElement.prototype.getContext=function(k,...a){return /webgl/.test(k)?null:g.call(this,k,...a)}}</` + "script>"));
  document.close();
});
