# Email Archiver Worker

This repository contains a complete, production-grade Cloudflare Worker for archiving emails. It is designed to be a
highly reliable, self-contained system that acts as the single source of truth for all incoming email data and its
primary artifacts.

## ## Features

* **Reliable Ingestion**: Uses Cloudflare Queues to ensure no email is lost during processing.
* **Intelligent Forwarding Detection**: Intelligently parses both `.eml` attachments and quoted text to correctly
  identify the original sender, subject, and date from forwarded emails.
* **Dynamic Tagging**: Automatically parses subaddresses (e.g., `archive+work-project@domain.com`) to create sortable
  and filterable tags.
* **Rich Data Archival**: Stores the raw email, individual attachments in R2, and detailed metadata in a D1 SQL
  database.
* **PDF Artifact Generation**: Immediately after archiving, it uses the Cloudflare Headless Browser to render a
  high-fidelity PDF of the email, which is then also stored in R2.
* **Sortable R2 Storage**: Uses a time-prefixed, parseable filename structure in R2, making all files (emails,
  attachments, and PDFs) chronologically sortable by name.
* **Deterministic IDs**: Uses a time-sortable, content-hashed ID generation library (`pushID`) to create stable, unique
  identifiers for all records.

---

## ## Setup & Deployment

This project is designed for a fast, automated setup and deployment process directly from your command line
using `wrangler`.

### ### Part 1: Prerequisites

1. **Clone this Repository**:
   ```sh
   git clone [https://github.com/divortio/email-archiver](https://github.com/divortio/email-archiver)
   cd email-archiver
   ```

2. **Install Dependencies**:
   ```sh
   npm install
   ```

### ### Part 2: Create Cloudflare Resources

Run these commands from your local machine to create the necessary infrastructure.

1. **Create D1 Database & R2 Bucket**:
   ```sh
   wrangler d1 create email-db
   wrangler r2 bucket create email-archive
   ```

2. **Create the Processing Queue**:
   ```sh
   wrangler queues create email-processing-queue
   ```

### ### Part 3: Configuration and Deployment

1. **Configure `wrangler.toml`**:
   Open the `wrangler.toml` file and replace the placeholder `<your-database-id>` with the actual ID of the `email-db`
   you created. You can find this by running `wrangler d1 list`.

2. **Deploy the Worker**:
   The `deploy` command is configured to automatically run the database migrations before deploying the worker.
   ```sh
   npm run deploy
   ```

### ### Part 4: Enable Email Routing

1. In the Cloudflare Dashboard, go to your domain -> **Email** -> **Email Routing**.
2. Create a route for a custom address (e.g., `archive@yourdomain.com`). This will automatically handle subaddresses.
3. Set the **Action** to **Send to a Worker**.
4. Choose the **`email-archiver`** worker from the dropdown list and save the route.

Your email archiving system is now live.