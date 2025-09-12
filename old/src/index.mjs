/**
 * @file Cloudflare Worker for ingesting and archiving emails.
 * @version 1.2.0
 */

import {PostalMime} from "postal-mime";
import {formatInTimeZone} from 'date-fns-tz';
import {pushID} from './pushID.mjs';

/**
 * @typedef {import('@cloudflare/workers-types').D1Database} D1Database
 * @typedef {import('@cloudflare/workers-types').R2Bucket} R2Bucket
 * @typedef {import('@cloudflare/workers-types').Queue} Queue
 * @typedef {import('@cloudflare/workers-types').D1PreparedStatement} D1PreparedStatement
 */

/**
 * @typedef {object} Env
 * @property {D1Database} D1_DB
 * @property {R2Bucket} R2_ARCHIVE
 * @property {Queue} EMAIL_QUEUE
 * @property {string} TIMEZONE
 */

const utils = {
    /**
     * @param {ArrayBuffer} buffer
     * @returns {Promise<string>}
     */
    async sha256(buffer) {
        const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
        const hashArray = Array.from(new Uint8Array(hashBuffer));
        return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
    },
    /**
     * @param {string} filename
     * @returns {string | null}
     */
    getFileExtension(filename) {
        if (!filename || !filename.includes('.')) return null;
        return filename.slice((filename.lastIndexOf(".") - 1 >>> 0) + 2).toLowerCase();
    },
    /**
     * @param {string} filename
     * @returns {string}
     */
    sanitizeFilename(filename) {
        return filename.replace(/[\\/?%*:|"<>]/g, '-');
    },
    /**
     * @param {Date | null} dateObject
     * @param {string} timeZone
     * @returns {{date_et: string|null, timestamp_et: string|null, unix_seconds: number|null}}
     */
    formatDateTime(dateObject, timeZone) {
        if (!dateObject || isNaN(dateObject.getTime())) {
            return {date_et: null, timestamp_et: null, unix_seconds: null};
        }
        const date_et = formatInTimeZone(dateObject, timeZone, 'yyyy-MM-dd');
        const timestamp_et = formatInTimeZone(dateObject, timeZone, "yyyy-MM-dd HH:mm:ss.SSS");
        const unix_seconds = Math.floor(dateObject.getTime() / 1000);
        return {date_et, timestamp_et, unix_seconds};
    },
    /**
     * @param {string} emailAddress
     * @returns {{subaddress: string|null, tagsStr: string}}
     */
    parseSubaddress(emailAddress) {
        const atIndex = emailAddress.indexOf('@');
        const plusIndex = emailAddress.indexOf('+');
        if (plusIndex === -1 || plusIndex > atIndex) return {subaddress: null, tagsStr: 'EMAIL'};
        const subaddress = emailAddress.substring(plusIndex + 1, atIndex);
        if (!subaddress) return {subaddress: null, tagsStr: 'EMAIL'};
        const tagsStr = subaddress.split('-').map(part => part.toUpperCase()).join('-');
        return {subaddress, tagsStr};
    },
};

/**
 * @param {object} parsedEmail
 * @returns {Promise<{sourceEmail: object, isForwarded: boolean, forwardedAtDate: Date|null}>}
 */
async function parseForwardedEmail(parsedEmail) {
    const attachedEmail = parsedEmail.attachments.find(att => att.mimeType === "message/rfc822");
    if (attachedEmail) {
        return {
            sourceEmail: await new PostalMime().parse(attachedEmail.content),
            isForwarded: true,
            forwardedAtDate: parsedEmail.headers.date ? new Date(parsedEmail.headers.date) : null,
        };
    }
    const textBody = parsedEmail.text;
    if (textBody) {
        const gmailMatch = textBody.match(/-+ Forwarded message -+([\s\S]+)/);
        const outlookMatch = textBody.match(/From: .+\nSent: .+/);
        let headerBlock = null;
        if (gmailMatch) headerBlock = gmailMatch[1];
        else if (outlookMatch) headerBlock = textBody;
        if (headerBlock) {
            const fromMatch = headerBlock.match(/From: (.+)/);
            const dateMatch = headerBlock.match(/Date: (.+)|Sent: (.+)/);
            const subjectMatch = headerBlock.match(/Subject: (.+)/);
            if (fromMatch && dateMatch && subjectMatch) {
                const originalHeaders = {
                    from: {text: fromMatch[1].trim()},
                    date: dateMatch[1] ? dateMatch[1].trim() : dateMatch[2].trim(),
                    subject: subjectMatch[1].trim(),
                };
                const sourceEmail = {...parsedEmail, headers: {...parsedEmail.headers, ...originalHeaders}};
                return {
                    sourceEmail: sourceEmail,
                    isForwarded: true,
                    forwardedAtDate: parsedEmail.headers.date ? new Date(parsedEmail.headers.date) : null,
                };
            }
        }
    }
    return {
        sourceEmail: parsedEmail,
        isForwarded: false,
        forwardedAtDate: null,
    };
}

/**
 * @param {object} attachment
 * @param {string} emailRecordId
 * @param {Date} originalAtDate
 * @param {string} tagsStr
 * @param {Env} env
 * @returns {Promise<{filename: string, size: number, d1Statements: D1PreparedStatement[]}>}
 */
async function processSingleAttachment(attachment, emailRecordId, originalAtDate, tagsStr, env) {
    const originalFilename = attachment.filename || 'untitled';
    const sanitizedFilename = utils.sanitizeFilename(originalFilename);
    const attachmentSize = attachment.content.byteLength;
    const sha256_hash = await utils.sha256(attachment.content);
    const extension = utils.getFileExtension(originalFilename);

    const attachmentId = pushID.newHashID({
        time: originalAtDate,
        data: sha256_hash
    });

    const timestampPrefix = utils.formatDateTime(originalAtDate, env.TIMEZONE).date_et;
    const attachmentR2Key = `${timestampPrefix}_EMAIL_${emailRecordId}_${tagsStr}_${attachmentId}_${sanitizedFilename}`;

    const r2Object = await env.R2_ARCHIVE.put(attachmentR2Key, attachment.content, {
        httpMetadata: {contentType: attachment.mimeType},
        customMetadata: {sha256: sha256_hash, filename: originalFilename, emailId: emailRecordId},
        sha256: sha256_hash,
    });

    const d1Statements = [];
    const sentDateFields = utils.formatDateTime(originalAtDate, env.TIMEZONE);

    d1Statements.push(env.D1_DB.prepare(
        `INSERT INTO email_attachments (id, email_id, r2_key, filename, content_type, content_id, size_bytes, file_extension, sha256_hash, sent_date_et, sent_timestamp_et, sent_unix_seconds)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
        attachmentId, emailRecordId, attachmentR2Key, originalFilename, attachment.mimeType,
        attachment.contentId || null, attachmentSize, extension, sha256_hash,
        sentDateFields.date_et, sentDateFields.timestamp_et, sentDateFields.unix_seconds
    ));

    const uploadedDateFields = utils.formatDateTime(r2Object.uploaded, env.TIMEZONE);
    d1Statements.push(env.D1_DB.prepare(
        `INSERT INTO r2_email_objects (key, attachment_id, email_id, filename, content_type, content_id, size_bytes, file_extension, sha256_hash, sent_date_et, sent_timestamp_et, sent_unix_seconds, version, etag, http_etag, uploaded_date_et, uploaded_timestamp_et, uploaded_unix_seconds, http_metadata, custom_metadata)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
        r2Object.key, attachmentId, emailRecordId, originalFilename, attachment.mimeType, attachment.contentId || null, attachmentSize, extension, sha256_hash,
        sentDateFields.date_et, sentDateFields.timestamp_et, sentDateFields.unix_seconds,
        r2Object.version, r2Object.etag, r2Object.httpEtag,
        uploadedDateFields.date_et, uploadedDateFields.timestamp_et, uploadedDateFields.unix_seconds,
        JSON.stringify(r2Object.httpMetadata), JSON.stringify(r2Object.customMetadata)
    ));

    return {filename: originalFilename, size: attachmentSize, d1Statements};
}

export default {
    /**
     * @param {import('@cloudflare/workers-types').EmailMessage} message
     * @param {Env} env
     */
    async email(message, env) {
        const rawEmailArrayBuffer = await message.raw.arrayBuffer();
        await env.EMAIL_QUEUE.send({
            forwarder: message.from,
            worker: message.to,
            raw: rawEmailArrayBuffer,
        });
    },

    /**
     * @param {import('@cloudflare/workers-types').MessageBatch} batch
     * @param {Env} env
     */
    async queue(batch, env) {
        for (const message of batch.messages) {
            const processedAtDate = new Date();
            try {
                const {forwarder, worker, raw} = message.body;
                const {subaddress, tagsStr} = utils.parseSubaddress(worker);

                const parser = new PostalMime();
                const parsedEmail = await parser.parse(new Blob([raw]).stream());
                const {sourceEmail, isForwarded, forwardedAtDate} = await parseForwardedEmail(parsedEmail);

                const originalAtDate = sourceEmail.headers.date ? new Date(sourceEmail.headers.date) : processedAtDate;

                const emailRecordId = pushID.newHashID({
                    time: originalAtDate,
                    data: sourceEmail.html || sourceEmail.text
                });

                const timestampPrefix = utils.formatDateTime(originalAtDate, env.TIMEZONE).date_et;
                const rawEmailR2Key = `${timestampPrefix}_EMAIL_${emailRecordId}_${tagsStr}.eml`;

                const processableAttachments = sourceEmail.attachments.filter(att => att.mimeType !== "message/rfc822");
                const attachmentProcessingPromises = processableAttachments.map(attachment =>
                    processSingleAttachment(attachment, emailRecordId, originalAtDate, tagsStr, env)
                );
                const processedAttachments = await Promise.all(attachmentProcessingPromises);

                let totalAttachmentSizeBytes = 0;
                const attachmentFilenames = [];
                const d1Statements = [];
                for (const result of processedAttachments) {
                    totalAttachmentSizeBytes += result.size;
                    attachmentFilenames.push(result.filename);
                    d1Statements.push(...result.d1Statements);
                }

                await env.R2_ARCHIVE.put(rawEmailR2Key, raw);

                const processedDateFields = utils.formatDateTime(processedAtDate, env.TIMEZONE);
                const originalDateFields = utils.formatDateTime(originalAtDate, env.TIMEZONE);
                const forwardedDateFields = utils.formatDateTime(forwardedAtDate, env.TIMEZONE);

                const {headers, text, html} = sourceEmail;
                const emailInsertStmt = env.D1_DB.prepare(
                    `INSERT INTO
                         email_archive (id, message_id, raw_r2_key, original_from, original_to, original_subject,
                                 original_date_et, original_timestamp_et, original_unix_seconds, processed_date_et,
                                 processed_timestamp_et, processed_unix_seconds, forwarded_date_et,
                                 forwarded_timestamp_et, forwarded_unix_seconds, text_body, html_body,
                                 forwarder_address, worker_address, subaddress, tags_str, is_forwarded,
                                 email_size_bytes, has_attachments, attachment_count, total_attachment_size_bytes,
                                 attachment_filenames)
                         VALUES
                         (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
                ).bind(
                    emailRecordId, headers.messageId || null, rawEmailR2Key, headers.from?.text, headers.to?.text, headers.subject,
                    originalDateFields.date_et, originalDateFields.timestamp_et, originalDateFields.unix_seconds,
                    processedDateFields.date_et, processedDateFields.timestamp_et, processedDateFields.unix_seconds,
                    forwardedDateFields.date_et, forwardedDateFields.timestamp_et, forwardedDateFields.unix_seconds,
                    text, html, forwarder, worker, subaddress, tagsStr, isForwarded ? 1 : 0, raw.byteLength,
                    processedAttachments.length > 0 ? 1 : 0, processedAttachments.length, totalAttachmentSizeBytes, JSON.stringify(attachmentFilenames)
                );
                d1Statements.unshift(emailInsertStmt);

                await env.D1_DB.batch(d1Statements);
                message.ack();

            } catch (error) {
                console.error("Fatal error during email archival:", error);
                message.retry({delaySeconds: 60});
            }
        }
    },
};