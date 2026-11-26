let box;
let img;

export function mountLightbox(root) {
  box = root;
  img = root.querySelector('img');
  root.addEventListener('click', close);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close();
  });
}

function close() {
  box.classList.remove('show');
  img.removeAttribute('src');
}

export function openLightbox(url) {
  img.src = url;
  box.classList.add('show');
}
