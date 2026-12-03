import { request, escapeHtml, formatDate, todayIso, sortBy } from "./lib.js";

const view = document.getElementById("view");
const navToggle = document.querySelector(".nav-toggle");
const GENRES = ["Fiction", "Science", "History", "Computing"];
const state = { q: "", genre: "all", page: 1 };
let loansCache = null;

async function getLoans() {
  if (!loansCache) loansCache = (await request("/api/loans")).loans;
  return loansCache;
}

async function updateLoanCount() {
  const loans = await getLoans();
  document.querySelector(".loan-count").textContent = loans.length ? `${loans.length} on loan` : "";
}

/* Catalogue */

async function renderCatalogue() {
  const options = ["all", ...GENRES]
    .map((g) => `<option value="${g}">${g === "all" ? "All genres" : g}</option>`)
    .join("");
  view.innerHTML = `
    <h1>Catalogue</h1>
    <form class="search" role="search">
      <input type="search" name="q" placeholder="Search by title or author" aria-label="Search"
             value="${escapeHtml(state.q)}">
      <select name="genre" aria-label="Genre">${options}</select>
      <button type="submit">Search</button>
    </form>
    <p class="summary" aria-live="polite"></p>
    <ul class="book-list"></ul>
    <nav class="pager" aria-label="Pages" hidden>
      <button type="button" data-step="-1">Previous</button>
      <span class="page-info"></span>
      <button type="button" data-step="1">Next</button>
    </nav>`;

  const form = view.querySelector(".search");
  form.genre.value = state.genre;
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    state.q = form.q.value.trim();
    state.genre = form.genre.value;
    state.page = 1;
    loadBooks();
  });
  form.genre.addEventListener("change", () => form.requestSubmit());
  view.querySelector(".pager").addEventListener("click", (e) => {
    const step = Number(e.target.dataset.step);
    if (!step) return;
    state.page += step;
    loadBooks();
  });
  await loadBooks();
}

async function loadBooks() {
  const data = await request(encodeURI(`/api/books?q=${state.q}&genre=${state.genre}&page=${state.page}`));
  const summary = view.querySelector(".summary");
  const list = view.querySelector(".book-list");
  const pager = view.querySelector(".pager");
  if (!summary) return;

  summary.textContent = data.total
    ? `${data.total} ${data.total === 1 ? "book" : "books"}`
    : "No books found.";
  list.innerHTML = data.books
    .map((b) => `
      <li>
        <a href="#/book/${b.id}"><strong>${escapeHtml(b.title)}</strong></a>
        <span class="meta">${escapeHtml(b.author)} &middot; ${b.year} &middot; ${b.genre}</span>
      </li>`)
    .join("");

  pager.hidden = data.pages <= 1;
  pager.querySelector(".page-info").textContent = `Page ${data.page} of ${data.pages}`;
  pager.querySelector('[data-step="-1"]').disabled = data.page <= 1;
  pager.querySelector('[data-step="1"]').disabled = data.page >= data.pages;
}

/* Book detail */

async function renderBook(id) {
  const book = await request(`/api/books/${id}`).catch(() => null);
  if (!book || !book.id) {
    view.innerHTML = `<p>That book isn't in the catalogue. <a href="#/">Back to the catalogue</a></p>`;
    return;
  }
  const loan = (await getLoans()).find((l) => l.book_id === book.id);
  view.innerHTML = `
    <a class="back" href="#/">&larr; Catalogue</a>
    <article class="book">
      <h1>${escapeHtml(book.title)}</h1>
      <p class="byline">${escapeHtml(book.author)}, ${book.year}</p>
      <dl class="facts">
        <dt>Genre</dt><dd>${book.genre}</dd>
        <dt>Pages</dt><dd>${book.pages}</dd>
      </dl>
      <p>${escapeHtml(book.description)}</p>
      <div class="borrow">
        ${loan
          ? `<p class="on-loan">On loan to you, due ${formatDate(loan.due)}.</p>`
          : `<button type="button" class="primary" id="borrow">Borrow</button>`}
        <p class="status" role="status"></p>
      </div>
    </article>`;

  const button = view.querySelector("#borrow");
  if (!button) return;
  const status = view.querySelector(".status");
  button.addEventListener("click", async () => {
    button.disabled = true;
    status.classList.remove("error");
    try {
      await request("/api/loans", { method: "POST", body: { book_id: book.id } });
      status.textContent = "Borrowed! You'll find it under My loans.";
      button.remove();
      updateLoanCount();
    } catch (err) {
      status.textContent = err.message;
      status.classList.add("error");
      button.disabled = false;
    }
  });
}

/* My loans */

function loanRow(loan) {
  const overdue = loan.due < todayIso();
  return `
    <li class="loan${overdue ? " overdue" : ""}" data-id="${loan.id}">
      <div class="loan-book">
        <a href="#/book/${loan.book_id}">${escapeHtml(loan.title)}</a>
        <span class="meta">${escapeHtml(loan.author)}</span>
      </div>
      <div class="due">${overdue ? "Overdue since" : "Due"} <time datetime="${loan.due}">${formatDate(loan.due)}</time></div>
      <div class="loan-actions">
        <button type="button" data-action="renew">Renew</button>
        <button type="button" data-action="return" onclick="return confirm('Return this book to the library?')">Return</button>
      </div>
    </li>`;
}

async function renderLoans() {
  const loans = sortBy(await getLoans(), "due");
  view.innerHTML = `
    <h1>My loans</h1>
    <p class="hint">Sorted by due date, soonest first.</p>
    ${loans.length
      ? `<ul class="loan-list">${loans.map(loanRow).join("")}</ul>`
      : `<p>You have no books on loan.</p>`}`;
}

view.addEventListener("click", async (e) => {
  const button = e.target.closest(".loan-actions button");
  if (!button) return;
  const id = button.closest(".loan").dataset.id;
  button.disabled = true;
  await request(`/api/loans/${id}/${button.dataset.action}`, { method: "POST" });
  loansCache = null;
  await renderLoans();
  updateLoanCount();
});

/* Routing */

async function route() {
  navToggle.setAttribute("aria-expanded", "false");
  const path = location.hash.slice(1) || "/";
  const book = path.match(/^\/book\/(\d+)$/);
  if (book) await renderBook(Number(book[1]));
  else if (path === "/loans") await renderLoans();
  else await renderCatalogue();
}

navToggle.addEventListener("click", () => {
  const open = navToggle.getAttribute("aria-expanded") === "true";
  navToggle.setAttribute("aria-expanded", String(!open));
});

window.addEventListener("hashchange", route);
route();
updateLoanCount();
