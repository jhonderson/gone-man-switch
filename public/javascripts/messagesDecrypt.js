// The encrypted message comes after the "#" of the link, so it is not sent when opening the page.
// Otherwise the server (or a proxy) would reject long messages because the URL is too long
const encryptionPayload = document.getElementById('encryptionPayload');

function loadEncryptionPayload() {
  if (window.location.hash.length > 1) {
    encryptionPayload.value = decodeURIComponent(window.location.hash.substring(1));
  }
}

window.addEventListener('hashchange', loadEncryptionPayload);
loadEncryptionPayload();
