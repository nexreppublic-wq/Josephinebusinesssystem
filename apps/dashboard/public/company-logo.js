import { escapeHtml as esc } from "./approval-renderers/shared.js";

// Company logos are unmasked brand artwork, not profile/avatar images.
export function companyLogoMarkup({ logo = "", companyName = "", initial = "AI", compact = false } = {}) {
  const image = Boolean(logo) && !compact;
  return `<span class="company-logo${compact ? " company-logo--compact" : !image ? " company-logo--fallback" : ""}" data-company-logo><span class="brand-mark company-logo__fallback" ${image ? "hidden" : ""}>${esc(initial)}</span>${image ? `<img class="company-logo__image" src="${esc(logo)}" alt="${esc(companyName)}">` : ""}</span>`;
}

export function bindCompanyLogoFallbacks(root = document) {
  root.querySelectorAll(".company-logo__image").forEach(image => {
    const fallback = () => {
      image.hidden = true;
      image.parentElement.classList.add("company-logo--fallback");
      image.parentElement.querySelector(".company-logo__fallback").hidden = false;
      image.closest(".has-company-logo")?.classList.remove("has-company-logo");
    };
    image.addEventListener("error", fallback, { once: true });
    if (image.complete && image.naturalWidth === 0) fallback();
  });
}

export function mountCompanyLogo(target, options) {
  target.innerHTML = companyLogoMarkup(options);
  target.closest(".company-brand-area")?.classList.toggle("has-company-logo", Boolean(options.logo) && !options.compact);
  bindCompanyLogoFallbacks(target);
}
