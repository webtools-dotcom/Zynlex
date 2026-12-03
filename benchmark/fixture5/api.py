"""Shelfwise API. A visitor's loans live in a cookie, so every browser
session starts from the same sample account."""
import json
from datetime import date, timedelta
from urllib.parse import quote, unquote

PER_PAGE = 8
LOAN_DAYS = 14
MAX_LOANS = 5

BOOKS = [
    {"id": 1, "title": "Dune", "author": "Frank Herbert", "year": 1965, "genre": "Fiction", "pages": 412,
     "description": "Politics, prophecy and sandworms on the desert planet Arrakis."},
    {"id": 2, "title": "C++ Primer", "author": "Stanley B. Lippman", "year": 2012, "genre": "Computing", "pages": 976,
     "description": "A thorough introduction to modern C++, from basics to templates."},
    {"id": 3, "title": "The Left Hand of Darkness", "author": "Ursula K. Le Guin", "year": 1969, "genre": "Fiction",
     "pages": 304, "description": "An envoy visits a winter world whose people have no fixed gender."},
    {"id": 4, "title": "A Brief History of Time", "author": "Stephen Hawking", "year": 1988, "genre": "Science",
     "pages": 212, "description": "Black holes, the big bang and the nature of time for the general reader."},
    {"id": 5, "title": "Pride & Prejudice", "author": "Jane Austen", "year": 1813, "genre": "Fiction", "pages": 432,
     "description": "Elizabeth Bennet and Mr Darcy misjudge each other, at length and with wit."},
    {"id": 6, "title": "The Pragmatic Programmer", "author": "Andrew Hunt and David Thomas", "year": 1999,
     "genre": "Computing", "pages": 352, "description": "Practical habits for writing software that lasts."},
    {"id": 7, "title": "Sapiens", "author": "Yuval Noah Harari", "year": 2011, "genre": "History", "pages": 443,
     "description": "A sweeping account of how our species came to run the planet."},
    {"id": 8, "title": "The Selfish Gene", "author": "Richard Dawkins", "year": 1976, "genre": "Science", "pages": 360,
     "description": "Evolution told from the point of view of the gene."},
    {"id": 9, "title": "Beloved", "author": "Toni Morrison", "year": 1987, "genre": "Fiction", "pages": 324,
     "description": "A mother in post-war Ohio is haunted by the past she escaped."},
    {"id": 10, "title": "Structure and Interpretation of Computer Programs", "author": "Harold Abelson and Gerald Sussman",
     "year": 1985, "genre": "Computing", "pages": 657, "description": "The classic MIT course on abstraction, in Scheme."},
    {"id": 11, "title": "The Guns of August", "author": "Barbara W. Tuchman", "year": 1962, "genre": "History",
     "pages": 511, "description": "The first month of the First World War, day by day."},
    {"id": 12, "title": "Cosmos", "author": "Carl Sagan", "year": 1980, "genre": "Science", "pages": 396,
     "description": "A tour of the universe and of the people who learned to read it."},
    {"id": 13, "title": "Middlemarch", "author": "George Eliot", "year": 1871, "genre": "Fiction", "pages": 880,
     "description": "Ambition and marriage in a provincial English town."},
    {"id": 14, "title": "The Mythical Man-Month", "author": "Frederick P. Brooks Jr.", "year": 1975,
     "genre": "Computing", "pages": 322, "description": "Why adding people to a late project makes it later."},
    {"id": 15, "title": "SPQR", "author": "Mary Beard", "year": 2015, "genre": "History", "pages": 608,
     "description": "A thousand years of ancient Rome, retold."},
    {"id": 16, "title": "The Double Helix", "author": "James D. Watson", "year": 1968, "genre": "Science", "pages": 226,
     "description": "A personal account of the race to find the structure of DNA."},
    {"id": 17, "title": "Crime & Punishment", "author": "Fyodor Dostoevsky", "year": 1866, "genre": "Fiction",
     "pages": 671, "description": "A student in St Petersburg commits a murder and cannot escape it."},
    {"id": 18, "title": "Code", "author": "Charles Petzold", "year": 1999, "genre": "Computing", "pages": 400,
     "description": "From flashlights and telegraphs to how a computer really works."},
    {"id": 19, "title": "The Silk Roads", "author": "Peter Frankopan", "year": 2015, "genre": "History", "pages": 645,
     "description": "World history seen from the trade routes between east and west."},
    {"id": 20, "title": "Silent Spring", "author": "Rachel Carson", "year": 1962, "genre": "Science", "pages": 378,
     "description": "The book that started the modern environmental movement."},
    {"id": 21, "title": "Things Fall Apart", "author": "Chinua Achebe", "year": 1958, "genre": "Fiction", "pages": 209,
     "description": "Okonkwo's village meets the arrival of colonial rule."},
    {"id": 22, "title": "Clean Code", "author": "Robert C. Martin", "year": 2008, "genre": "Computing", "pages": 464,
     "description": "Rules of thumb for readable, maintainable code."},
    {"id": 23, "title": "The Gene", "author": "Siddhartha Mukherjee", "year": 2016, "genre": "Science", "pages": 592,
     "description": "An intimate history of heredity, from Mendel to gene editing."},
    {"id": 24, "title": "Wolf Hall", "author": "Hilary Mantel", "year": 2009, "genre": "Fiction", "pages": 653,
     "description": "Thomas Cromwell rises at the court of Henry VIII."},
    {"id": 25, "title": "Postwar", "author": "Tony Judt", "year": 2005, "genre": "History", "pages": 878,
     "description": "Europe from 1945 to the turn of the century."},
    {"id": 26, "title": "Zen and the Art of Motorcycle Maintenance", "author": "Robert M. Pirsig", "year": 1974,
     "genre": "Fiction", "pages": 418, "description": "A road trip across America and an inquiry into quality."},
]

# The sample account: (book id, days until due) for the loans a new visitor starts with.
SEED_LOANS = [(13, 19), (20, -3), (24, 30), (7, 5)]


def arg(query, name, default=""):
    return (query.get(name) or [default])[0]


def find_book(book_id):
    return next((b for b in BOOKS if str(b["id"]) == str(book_id)), None)


def summary(book):
    return {k: book[k] for k in ("id", "title", "author", "year", "genre")}


def load_loans(cookies):
    raw = cookies.get("loans")
    if raw is None:
        today = date.today()
        return [{"id": i + 1, "book_id": book_id, "due": (today + timedelta(days=days)).isoformat()}
                for i, (book_id, days) in enumerate(SEED_LOANS)]
    try:
        return json.loads(unquote(raw))
    except ValueError:
        return []


def save_loans(loans):
    value = quote(json.dumps(loans, separators=(",", ":")), safe="")
    return {"Set-Cookie": f"loans={value}; Path=/; SameSite=Lax"}


def loan_view(loan):
    book = find_book(loan["book_id"])
    return {**loan, "title": book["title"], "author": book["author"]}


def handle(method, path, query, body, cookies):
    parts = [p for p in path.split("/") if p][1:]  # drop "api"
    body = body or {}

    if method == "GET" and parts == ["books"]:
        q = arg(query, "q").strip().lower()
        genre = arg(query, "genre", "all")
        try:
            page = max(1, int(arg(query, "page", "1")))
        except ValueError:
            page = 1
        found = [summary(b) for b in BOOKS
                 if (not q or q in b["title"].lower() or q in b["author"].lower())
                 and (genre == "all" or b["genre"] == genre)]
        found.sort(key=lambda b: b["title"].lower())
        total = len(found)
        pages = max(1, round(total / PER_PAGE))
        start = (page - 1) * PER_PAGE
        return 200, {"books": found[start:start + PER_PAGE], "total": total, "page": page, "pages": pages}

    if method == "GET" and parts[:1] == ["books"] and len(parts) == 2:
        book = find_book(parts[1])
        if not book:
            return 404, {"error": "No such book."}
        return 200, book

    if parts == ["loans"]:
        loans = load_loans(cookies)
        if method == "GET":
            return 200, {"loans": [loan_view(l) for l in loans]}
        book = find_book(body.get("book_id"))
        if not book:
            return 404, {"error": "No such book."}
        if any(l["book_id"] == book["id"] for l in loans):
            return 409, {"error": "You already have this book."}
        if len(loans) >= MAX_LOANS:
            return 409, {"error": f"You can have at most {MAX_LOANS} books on loan at a time."}
        loan = {"id": max([l["id"] for l in loans], default=0) + 1, "book_id": book["id"],
                "due": (date.today() + timedelta(days=LOAN_DAYS)).isoformat()}
        return 201, loan_view(loan), save_loans(loans + [loan])

    if method == "POST" and parts[:1] == ["loans"] and len(parts) == 3:
        loans = load_loans(cookies)
        loan = next((l for l in loans if str(l["id"]) == parts[1]), None)
        if not loan:
            return 404, {"error": "No such loan."}
        if parts[2] == "renew":
            loan["due"] = (date.today() + timedelta(days=LOAN_DAYS)).isoformat()
            return 200, loan_view(loan), save_loans(loans)
        if parts[2] == "return":
            return 200, {"ok": True}, save_loans([l for l in loans if l is not loan])

    return 404, {"error": "Not found."}
