// routes/contactRoutes.js
const express = require('express');
const router = express.Router();

/* ─────────────────────────────────────────────
   GET /api/contacts
───────────────────────────────────────────── */
router.get('/api/contacts', async (req, res) => {
  const pool = req.app.get('pool');
  const {
    seller_id,
    search = '',
    template = '',
    company = '',
    response_type = '',
    page = 1,
    limit = 10,
  } = req.query;

  if (!seller_id) {
    return res.status(400).json({ success: false, message: 'seller_id is required' });
  }

  try {
    const limitNum = Number(limit);
    const offset = (Number(page) - 1) * limitNum;

    let whereConditions = ['e.seller_id = ?'];
    let values = [seller_id];

    // Search filter
    if (search) {
      const p = `%${search}%`;
      whereConditions.push(`(
        e.company_name LIKE ? OR
        e.product_name LIKE ? OR
        e.contact_name LIKE ? OR
        e.email LIKE ? OR
        e.hsn_code LIKE ?
      )`);
      values.push(p, p, p, p, p);
    }

    // Template filter
    if (template && template !== 'all') {
      whereConditions.push(`e.template_used = ?`);
      values.push(template);
    }

    // Company filter (exact name)
    if (company && company !== 'all') {
      whereConditions.push(`e.company_name = ?`);
      values.push(company);
    }

    // Response type filter
    if (response_type && response_type !== 'all') {
      if (response_type === 'interested') {
        whereConditions.push(`e.response = 'interested'`);
      } else if (response_type === 'not_interested') {
        whereConditions.push(`e.response = 'not_interested'`);
      } else if (response_type === 'replied') {
        whereConditions.push(`(e.reply_date IS NOT NULL OR e.responded_at IS NOT NULL)`);
      } else if (response_type === 'sent') {
        whereConditions.push(`e.status = 'sent'`);
      }
    }

    const whereClause = `WHERE ${whereConditions.join(' AND ')}`;

    // Total buyers
    const [countResult] = await pool.query(
      `SELECT COUNT(DISTINCT e.buyer_id) AS total
       FROM email_history_companies e
       ${whereClause}`,
      values
    );
    const total = countResult[0]?.total || 0;

    // One row per buyer, so LIMIT works on buyers
    const [results] = await pool.query(
      `SELECT
         e.buyer_id,
         MAX(e.contact_name)  AS contact_name,
         MAX(e.from_email)    AS from_email,
         MAX(e.company_name)  AS company_name,
         MAX(e.product_name)  AS product_name,
         MAX(e.template_used) AS template_used,
         MAX(e.email)         AS email,
         MAX(e.hsn_code)      AS hsn_code,
         COUNT(*)             AS interaction_count,
         MAX(e.response = 'interested')      AS has_interested,
         MAX(e.response = 'not_interested')  AS has_not_interested,
         MAX(e.reply_date IS NOT NULL OR e.responded_at IS NOT NULL) AS has_replied,
         MAX(e.status = 'sent')              AS has_sent,
         MAX(COALESCE(e.reply_date, e.responded_at, e.sent_at)) AS last_interaction
       FROM email_history_companies e
       ${whereClause}
       GROUP BY e.buyer_id
       ORDER BY last_interaction DESC
       LIMIT ? OFFSET ?`,
      [...values, limitNum, offset]
    );

    const data = results.map((r) => ({
      buyer_id: r.buyer_id,
      contact_name: r.contact_name || 'Unknown',
      from_email: r.from_email || '',
      company_name: r.company_name || '',
      product_name: r.product_name || '',
      template_used: r.template_used || '',
      phone: r.contact_name && /^\+?\d+$/.test(r.contact_name) ? r.contact_name : '',
      interaction_count: Number(r.interaction_count),
      status: r.has_sent ? 'sent' : 'pending',
      response: r.has_interested
        ? 'interested'
        : r.has_not_interested
        ? 'not_interested'
        : r.has_replied
        ? 'replied'
        : null,
      email: r.email || r.from_email || '',
      last_interaction: r.last_interaction,
      hsn_code: r.hsn_code || '',
    }));

    res.json({
      success: true,
      data,
      total,
      pagination: {
        total,
        page: Number(page),
        limit: limitNum,
        totalPages: Math.ceil(total / limitNum),
      },
    });
  } catch (error) {
    console.error('Error fetching contacts:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching contacts',
      error: error.message,
    });
  }
});

/* ─────────────────────────────────────────────
   GET /api/contacts/companies
───────────────────────────────────────────── */
router.get('/api/contacts/companies', async (req, res) => {
  const pool = req.app.get('pool');
  const { seller_id } = req.query;

  if (!seller_id) {
    return res.status(400).json({ success: false, message: 'seller_id is required' });
  }

  try {
    const [companies] = await pool.query(
      `SELECT DISTINCT company_name AS company
       FROM email_history_companies
       WHERE seller_id = ?
         AND company_name IS NOT NULL
         AND company_name != ''
       ORDER BY company_name
       LIMIT 500`,
      [seller_id]
    );

    res.json(companies);
  } catch (error) {
    console.error('Error fetching contacts companies:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching companies',
      error: error.message,
    });
  }
});

/* ─────────────────────────────────────────────
   GET /api/contacts/stats
───────────────────────────────────────────── */
router.get('/api/contacts/stats', async (req, res) => {
  const pool = req.app.get('pool');
  const { seller_id } = req.query;

  if (!seller_id) {
    return res.status(400).json({ success: false, message: 'seller_id is required' });
  }

  try {
    // Each buyer counted once, same priority as the list
    const [rows] = await pool.query(
      `SELECT
         COUNT(*) AS total,
         COALESCE(SUM(resp = 'interested'), 0)     AS interested,
         COALESCE(SUM(resp = 'not_interested'), 0) AS not_interested,
         COALESCE(SUM(resp = 'pending'), 0)        AS pending
       FROM (
         SELECT buyer_id,
           CASE
             WHEN MAX(response = 'interested') = 1     THEN 'interested'
             WHEN MAX(response = 'not_interested') = 1 THEN 'not_interested'
             ELSE 'pending'
           END AS resp
         FROM email_history_companies
         WHERE seller_id = ?
         GROUP BY buyer_id
       ) t`,
      [seller_id]
    );

    const r = rows[0] || {};
    res.json({
      success: true,
      data: {
        total: Number(r.total) || 0,
        interested: Number(r.interested) || 0,
        not_interested: Number(r.not_interested) || 0,
        pending: Number(r.pending) || 0,
      },
    });
  } catch (error) {
    console.error('Error fetching contacts stats:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching contacts stats',
      error: error.message,
    });
  }
});

/* ─────────────────────────────────────────────
   GET /api/contacts/templates
───────────────────────────────────────────── */
router.get('/api/contacts/templates', async (req, res) => {
  const pool = req.app.get('pool');
  const { seller_id } = req.query;

  if (!seller_id) {
    return res.status(400).json({ success: false, message: 'seller_id is required' });
  }

  try {
    const [templates] = await pool.query(
      `SELECT DISTINCT template_used AS template
       FROM email_history_companies
       WHERE seller_id = ?
         AND template_used IS NOT NULL
         AND template_used != ''
       ORDER BY template_used
       LIMIT 100`,
      [seller_id]
    );

    res.json(templates);
  } catch (error) {
    console.error('Error fetching contacts templates:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching templates',
      error: error.message,
    });
  }
});


/* ─────────────────────────────────────────────
   GET /api/contacts/search
───────────────────────────────────────────── */
router.get('/api/contacts/search', async (req, res) => {
  const pool = req.app.get('pool');
  const { seller_id, q = '', page = 1, limit = 10 } = req.query;

  if (!seller_id) {
    return res.status(400).json({ success: false, message: 'seller_id is required' });
  }

  try {
    const offset = (Number(page) - 1) * Number(limit);
    const limitNum = Number(limit);

    const searchPattern = `%${q}%`;

    const [results] = await pool.query(
      `
      SELECT 
        buyer_id,
        MAX(contact_name) as contact_name,
        MAX(from_email) as from_email,
        MAX(to_email) as to_email,
        MAX(company_name) as company_name,
        MAX(country) as country,
        MAX(product_name) as product_name,
        MAX(template_used) as template_used,
        COUNT(*) as interaction_count,
        MAX(CASE WHEN LOWER(status) = 'sent' THEN 1 ELSE 0 END) as has_sent,
        MAX(CASE WHEN LOWER(response) = 'interested' THEN 1 ELSE 0 END) as has_interested,
        MAX(CASE WHEN LOWER(response) = 'not_interested' THEN 1 ELSE 0 END) as has_not_interested,
        MAX(CASE WHEN reply_date IS NOT NULL OR responded_at IS NOT NULL THEN 1 ELSE 0 END) as has_replied,
        MAX(COALESCE(reply_date, responded_at, sent_at)) as last_interaction,
        MAX(email) as email
      FROM email_history_companies
      WHERE seller_id = ?
        AND (
          company_name LIKE ? OR 
          country LIKE ? OR 
          product_name LIKE ? OR 
          contact_name LIKE ? OR 
          to_email LIKE ? OR
          from_email LIKE ? OR
          email LIKE ?
        )
      GROUP BY buyer_id
      ORDER BY last_interaction DESC
      LIMIT ? OFFSET ?
    `,
      [
        seller_id,
        searchPattern,
        searchPattern,
        searchPattern,
        searchPattern,
        searchPattern,
        searchPattern,
        searchPattern,
        limitNum,
        offset,
      ]
    );

    const [countResult] = await pool.query(
      `
      SELECT COUNT(DISTINCT buyer_id) as total
      FROM email_history_companies
      WHERE seller_id = ?
        AND (
          company_name LIKE ? OR 
          country LIKE ? OR 
          product_name LIKE ? OR 
          contact_name LIKE ? OR 
          to_email LIKE ? OR
          from_email LIKE ? OR
          email LIKE ?
        )
    `,
      [
        seller_id,
        searchPattern,
        searchPattern,
        searchPattern,
        searchPattern,
        searchPattern,
        searchPattern,
        searchPattern,
      ]
    );

    const cleanedResults = results.map((contact) => ({
      buyer_id: contact.buyer_id,
      contact_name: contact.contact_name || 'Unknown',
      from_email: contact.from_email || '',
      to_email: contact.to_email || '',
      company_name: contact.company_name || '',
      country: contact.country || '',
      product_name: contact.product_name || '',
      template_used: contact.template_used || '',
      phone:
        contact.contact_name && contact.contact_name.match(/^\+?\d+$/)
          ? contact.contact_name
          : '',
      interaction_count: contact.interaction_count,
      status: contact.has_sent ? 'sent' : 'pending',
      response: contact.has_interested
        ? 'interested'
        : contact.has_not_interested
        ? 'not_interested'
        : contact.has_replied
        ? 'replied'
        : null,
      email: contact.email || contact.from_email || '',
      last_interaction: contact.last_interaction,
    }));

    res.json({
      success: true,
      data: cleanedResults,
      total: countResult[0]?.total || 0,
      pagination: {
        total: countResult[0]?.total || 0,
        page: Number(page),
        limit: limitNum,
        totalPages: Math.ceil((countResult[0]?.total || 0) / limitNum),
      },
    });
  } catch (error) {
    console.error('Error searching contacts:', error);
    res.status(500).json({
      success: false,
      message: 'Error searching contacts',
      error: error.message,
    });
  }
});



router.get('/api/replyhistory/:buyerId', async (req, res) => {
  const pool = req.app.get('pool');
  try {
    const buyerId = req.params.buyerId;
    const sellerId = req.query.sellerId;

    if (!sellerId) {
      return res.status(400).json({
        success: false,
        message: "sellerId is required"
      });
    }

    const query = `
      SELECT 
        id,
        batch_id,
        buyer_id,
        seller_id,
        from_email,
        to_email,
        subject,
        message,
        product_name,
        reply_date,
        company_name,
        contact_name,
        country,
        status,
        template_used,
        response,
        responded_at,
        sent_at,
        hsn_code 
      FROM email_history_companies
      WHERE buyer_id = ? AND seller_id = ?
      ORDER BY COALESCE(reply_date, responded_at, sent_at) DESC
    `;

    const [results] = await pool.query(query, [buyerId, sellerId]);

    if (results.length === 0) {
      return res.status(404).json({
        success: false,
        message: "No replies found for this buyer and seller"
      });
    }

    const cleanedResults = results.map(reply => {
      let cleanedSubject = reply.subject || '';
      cleanedSubject = cleanedSubject.replace(/\s*\[BATCH:[^\]]+\]/g, '');
      cleanedSubject = cleanedSubject.replace(/^Re:\s*/, '');

      let cleanedMessage = reply.message || '';

      if (reply.response !== 'interested') {
        const quotePatterns = [
          /\nOn\s+.+\s+wrote:\s*\n/i,
          /\n-----Original Message-----\s*\n/i,
          /\n>+\s*.+\n/i,
          /\n\n\n.*\nOn\s+/s
        ];

        let replyEndIndex = -1;
        for (const pattern of quotePatterns) {
          const match = cleanedMessage.match(pattern);
          if (match) {
            replyEndIndex = match.index;
            break;
          }
        }

        if (replyEndIndex !== -1) {
          cleanedMessage = cleanedMessage.substring(0, replyEndIndex).trim();
        } else {
          const parts = cleanedMessage.split(/\n\s*\n\s*\n/);
          if (parts.length > 0) {
            cleanedMessage = parts[0].trim();
          }
        }

        cleanedMessage = cleanedMessage
          .replace(/\\u003C/g, '<')
          .replace(/\\u003E/g, '>')
          .replace(/\[[^\]]*\]/g, '')
          .trim();
      }

      return {
        id: reply.id,
        batch_id: reply.batch_id,
        seller_id: reply.seller_id,
        buyer_id: reply.buyer_id,
        from_email: reply.from_email,
        to_email: reply.to_email,
        subject: cleanedSubject,
        message: cleanedMessage,
        product_name: reply.product_name,
        reply_date: reply.reply_date || reply.responded_at,
        company_name: reply.company_name,
        contact_name: reply.contact_name,
        country: reply.country,
        status: reply.status,
        template_used: reply.template_used,
        response: reply.response,
        responded_at: reply.responded_at,
        sent_at: reply.sent_at,
        hsn_code: reply.hsn_code || '' 
      };
    });

    res.json({
      success: true,
      count: cleanedResults.length,
      data: cleanedResults
    });

  } catch (error) {
    console.error("Error fetching buyer details:", error);
    res.status(500).json({
      success: false,
      message: "Error fetching buyer details",
      error: error.message
    });
  }
});

router.get('/api/replyhistory/:id', async (req, res) => {
  const pool = req.app.get('pool');
  try {
    const { id } = req.params;

    const query = `
      SELECT 
        id,
        batch_id,
        from_email,
        to_email,
        subject,
        message,
        product_name,
        reply_date,
        company_name,
        contact_name,
        country,
        status,
        template_used,
        response,
        responded_at,
        sent_at,
        hsn_code  
      FROM email_history_companies
      WHERE id = ?
      LIMIT 1
    `;

    const [results] = await pool.query(query, [id]);

    if (results.length === 0) {
      return res.status(404).json({ success: false, message: "Email reply not found" });
    }

    const reply = results[0];

    let cleanedSubject = reply.subject || '';
    cleanedSubject = cleanedSubject.replace(/\s*\[BATCH:[^\]]+\]/g, '');
    cleanedSubject = cleanedSubject.replace(/^Re:\s*/, '');

    let cleanedMessage = reply.message || '';
    const onIndex = cleanedMessage.indexOf('\nOn');
    if (onIndex !== -1) {
      cleanedMessage = cleanedMessage.substring(0, onIndex).trim();
    }

    cleanedMessage = cleanedMessage
      .replace(/\\u003C/g, '<')
      .replace(/\\u003E/g, '>')
      .trim();

    res.json({
      success: true,
      data: {
        id: reply.id,
        batch_id: reply.batch_id,
        from_email: reply.from_email,
        to_email: reply.to_email,
        subject: cleanedSubject,
        message: cleanedMessage,
        product_name: reply.product_name,
        reply_date: reply.reply_date,
        company_name: reply.company_name,
        contact_name: reply.contact_name,
        country: reply.country,
        status: reply.status,
        template_used: reply.template_used,
        response: reply.response,
        responded_at: reply.responded_at,
        hsn_code: reply.hsn_code || '' 
      }
    });

  } catch (error) {
    console.error("Error fetching email reply:", error);
    res.status(500).json({ success: false, message: "Error fetching email reply", error: error.message });
  }
});


router.get('/api/replyhistory/:buyerId/stats', async (req, res) => {
  const pool = req.app.get('pool');
  try {
    const buyerId = req.params.buyerId;
    const sellerId = req.query.sellerId;
 
    if (!sellerId) {
      return res.status(400).json({
        success: false,
        message: 'sellerId is required',
      });
    }
 
    const query = `
      SELECT 
        COUNT(*) as total,
        SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) as sent,
        SUM(CASE WHEN response = 'interested' THEN 1 ELSE 0 END) as interested,
        SUM(CASE WHEN response = 'not_interested' THEN 1 ELSE 0 END) as not_interested,
        SUM(CASE WHEN response IS NULL OR response = '' THEN 1 ELSE 0 END) as pending
      FROM email_history_companies
      WHERE buyer_id = ? AND seller_id = ?
    `;
 
    const [results] = await pool.query(query, [buyerId, sellerId]);
 
    res.json({
      success: true,
      data: {
        total: results[0]?.total || 0,
        sent: results[0]?.sent || 0,
        interested: results[0]?.interested || 0,
        not_interested: results[0]?.not_interested || 0,
        pending: results[0]?.pending || 0,
      },
    });
  } catch (error) {
    console.error('Error fetching contact stats:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching contact stats',
      error: error.message,
    });
  }
});
module.exports = router;