document.getElementById('year').textContent = new Date().getFullYear();

// Mobile nav toggle
const navToggle = document.getElementById('navToggle');
const navLinks = document.getElementById('navLinks');

navToggle.addEventListener('click', () => {
  const isOpen = navLinks.classList.toggle('open');
  navToggle.setAttribute('aria-expanded', isOpen);
});

navLinks.querySelectorAll('a').forEach(link => {
  link.addEventListener('click', () => {
    navLinks.classList.remove('open');
    navToggle.setAttribute('aria-expanded', 'false');
  });
});

// Reveal on scroll
const revealTargets = document.querySelectorAll('.project, .timeline-item, .mini-project, .skill-group');
const observer = new IntersectionObserver((entries) => {
  entries.forEach(entry => {
    if (entry.isIntersecting) {
      entry.target.classList.add('in-view');
      observer.unobserve(entry.target);
    }
  });
}, { threshold: 0.1 });

revealTargets.forEach(el => observer.observe(el));

// Case study accordions
document.querySelectorAll('.case-toggle').forEach(btn => {
  const target = document.getElementById(btn.getAttribute('aria-controls'));
  const label = btn.querySelector('.case-toggle-text');

  btn.addEventListener('click', () => {
    const isOpen = btn.getAttribute('aria-expanded') === 'true';

    if (isOpen) {
      // Closing: pin current height first so the collapse can animate from it.
      target.style.maxHeight = target.scrollHeight + 'px';
      requestAnimationFrame(() => {
        target.style.maxHeight = '0px';
      });
      btn.setAttribute('aria-expanded', 'false');
      label.textContent = 'View full case study';
    } else {
      target.style.maxHeight = target.scrollHeight + 'px';
      btn.setAttribute('aria-expanded', 'true');
      label.textContent = 'Hide full case study';
      target.addEventListener('transitionend', function onEnd(e) {
        if (e.propertyName === 'max-height' && btn.getAttribute('aria-expanded') === 'true') {
          target.style.maxHeight = 'none';
        }
        target.removeEventListener('transitionend', onEnd);
      });
    }
  });
});

// Lightbox for project gallery images
const lightbox = document.getElementById('lightbox');
const lightboxImg = document.getElementById('lightboxImg');
const lightboxClose = document.getElementById('lightboxClose');

document.querySelectorAll('.project-gallery img, .project-media img').forEach(img => {
  img.addEventListener('click', () => {
    lightboxImg.src = img.src;
    lightboxImg.alt = img.alt;
    lightbox.classList.add('open');
  });
});

function closeLightbox() {
  lightbox.classList.remove('open');
  lightboxImg.src = '';
}

lightboxClose.addEventListener('click', closeLightbox);
lightbox.addEventListener('click', (e) => {
  if (e.target === lightbox) closeLightbox();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeLightbox();
});
