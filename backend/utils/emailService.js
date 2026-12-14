import nodemailer from 'nodemailer';
import dotenv from 'dotenv';

dotenv.config();

// 1. Extract and AGGRESSIVELY CLEAN variables
const smtpUser =
  process.env.SMTP_USER?.replace(/['"]/g, '').trim() || 'orders@mi-kro.com';
const smtpPass = process.env.SMTP_PASS?.replace(/['"]/g, '').trim();

export const getOwnerEmail = () =>
  process.env.OWNER_EMAIL?.replace(/['"]/g, '').trim() || '';

const transporter = nodemailer.createTransport({
  host: 'netsol-smtp-oxcs.hostingplatform.com',
  port: 587,
  secure: false, // Must be false for port 587 (STARTTLS)
  auth: {
    user: smtpUser,
    pass: smtpPass,
  },
});

const formatShippingAddressHtml = (shippingAddress) => {
  if (!shippingAddress) return 'Address Not Provided';

  const streetLine = [
    shippingAddress.line1 || shippingAddress.street1 || '',
    shippingAddress.line2 || shippingAddress.street2 || '',
  ]
    .filter(Boolean)
    .join(' ');

  const cityStateZip = `${shippingAddress.city || ''}${
    shippingAddress.city && shippingAddress.state ? ', ' : ''
  }${shippingAddress.state || ''} ${
    shippingAddress.zip || shippingAddress.zipCode || ''
  }`.trim();

  return [
    shippingAddress.recipientName || '',
    shippingAddress.companyName || '',
    streetLine,
    cityStateZip,
    shippingAddress.country || 'US',
    shippingAddress.phone ? `Phone: ${shippingAddress.phone}` : '',
    shippingAddress.email ? `Email: ${shippingAddress.email}` : '',
  ]
    .filter(Boolean)
    .join('<br/>');
};

const buildItemsTableRowsHtml = (items) =>
  Array.isArray(items) && items.length > 0
    ? items
        .map(
          (item) => `
        <tr>
          <td style="padding: 10px; border-bottom: 1px solid #e2e8f0; text-align: left;">
            <strong>${item.name || item.description || 'Item'}</strong><br/>
            <span style="font-size: 12px; color: #64748b;">SKU: ${item.sku || 'N/A'}</span>
          </td>
          <td style="padding: 10px; border-bottom: 1px solid #e2e8f0; text-align: center;">${item.quantity || 1}</td>
          <td style="padding: 10px; border-bottom: 1px solid #e2e8f0; text-align: right;">$${Number(item.unitPrice || 0).toFixed(2)}</td>
          <td style="padding: 10px; border-bottom: 1px solid #e2e8f0; text-align: right;">$${Number(item.totalPrice || 0).toFixed(2)}</td>
        </tr>
      `,
        )
        .join('')
    : `<tr><td colspan="4" style="padding: 10px; text-align: center;">No items found in this order.</td></tr>`;

export const sendReceivingConfirmationEmail = async (
  customerEmail,
  receivingId,
  pdfBuffer,
) => {
  if (!smtpPass) {
    throw new Error(
      'SMTP_PASS is completely missing or empty in your backend .env file.',
    );
  }

  const mailOptions = {
    from: `"MI-KRO Orders" <${smtpUser}>`,
    to: customerEmail,
    subject: `Receiving Confirmation - Receipt #${receivingId}`,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; color: #334155;">
        <h2>Inbound Shipment Received</h2>
        <p>Hello,</p>
        <p>Your inbound cargo record has been successfully verified and added to our system under Receipt ID: <strong>${receivingId}</strong>.</p>
        <p>Please find the official receiving breakdown document attached as a PDF file for your internal records.</p>
        <br/>
        <p>Best Regards,</p>
        <p><strong>MI-KRO Operations Team</strong></p>
      </div>
    `,
    attachments: [
      {
        filename: `Receiving_Receipt_${receivingId}.pdf`,
        content: pdfBuffer,
        contentType: 'application/pdf',
      },
    ],
  };

  return await transporter.sendMail(mailOptions);
};

// Email function for pending orders
export const sendPendingOrderEmail = async (
  customerEmail,
  recipientName,
  orderNumber,
  subtotal,
) => {
  if (!smtpPass) {
    throw new Error(
      'SMTP_PASS is completely missing or empty in your backend .env file.',
    );
  }

  const mailOptions = {
    from: `"MI-KRO Orders" <${smtpUser}>`,
    to: customerEmail,
    subject: `Order Confirmation - Pending Approval (#${orderNumber})`,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; color: #334155;">
        <h2>Order Received &amp; Pending Review</h2>
        <p>Hello ${recipientName || 'Customer'},</p>
        <p>Your order <strong>#${orderNumber}</strong> has been received by our system.</p>
        <p>Because it triggered an administrative limit, it is currently marked as "Pending" and is awaiting manual approval.</p>
        <p><strong>Order Subtotal:</strong> $${Number(subtotal || 0).toFixed(2)}</p>
        <br/>
        <p>We will notify you once your order is approved and moving to fulfillment.</p>
        <p>Best Regards,</p>
        <p><strong>MI-KRO Operations Team</strong></p>
      </div>
    `,
  };

  return await transporter.sendMail(mailOptions);
};

// Email function for successful/standard order placements
export const sendOrderConfirmationEmail = async (customerEmail, orderData) => {
  if (!smtpPass) {
    throw new Error(
      'SMTP_PASS is completely missing or empty in your backend .env file.',
    );
  }

  const shipTo = formatShippingAddressHtml(orderData.shippingAddress);

  const orderDate = orderData.createdAt
    ? new Date(orderData.createdAt).toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      })
    : new Date().toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      });

  const itemsHtml = buildItemsTableRowsHtml(orderData.items);

  const mailOptions = {
    from: `"MI-KRO Orders" <${smtpUser}>`,
    to: customerEmail,
    subject: `Order Confirmation - #${orderData.orderNumber}`,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 650px; margin: 0 auto; color: #334155; border: 1px solid #e2e8f0; border-radius: 8px; overflow: hidden;">
        
        <!-- Header -->
        <div style="background-color: #0f172a; color: #ffffff; padding: 20px; text-align: center;">
          <h2 style="margin: 0;">Order Confirmation</h2>
          <p style="margin: 5px 0 0 0; color: #94a3b8;">Order #${orderData.orderNumber}</p>
        </div>

        <!-- Body -->
        <div style="padding: 20px;">
          <p>Hello ${orderData.shippingAddress?.recipientName || 'Customer'},</p>
          <p>Thank you for your order! We've received it and are currently processing it for fulfillment.</p>
          
          <!-- Order Meta Data -->
          <table style="width: 100%; margin-top: 20px; margin-bottom: 20px; font-size: 14px;">
            <tr>
              <td style="vertical-align: top; width: 50%;">
                <h4 style="margin: 0 0 5px 0; text-transform: uppercase; font-size: 12px; color: #64748b;">Ship To:</h4>
                <p style="margin: 0; line-height: 1.5;">${shipTo}</p>
              </td>
              <td style="vertical-align: top; width: 50%; text-align: right;">
                <h4 style="margin: 0 0 5px 0; text-transform: uppercase; font-size: 12px; color: #64748b;">Order Details:</h4>
                <p style="margin: 0; line-height: 1.5;">
                  <strong>Date:</strong> ${orderDate}<br/>
                  <strong>Carrier:</strong> ${orderData.shippingDetails?.carrierType || 'Standard'}<br/>
                  <strong>Service:</strong> ${orderData.shippingDetails?.serviceCode || 'Standard'}
                </p>
              </td>
            </tr>
          </table>

          <!-- Line Items Table -->
          <table style="width: 100%; border-collapse: collapse; font-size: 14px; margin-bottom: 20px;">
            <thead>
              <tr style="background-color: #f8fafc;">
                <th style="padding: 10px; border-bottom: 2px solid #e2e8f0; text-align: left;">Item Details</th>
                <th style="padding: 10px; border-bottom: 2px solid #e2e8f0; text-align: center;">Qty</th>
                <th style="padding: 10px; border-bottom: 2px solid #e2e8f0; text-align: right;">Price</th>
                <th style="padding: 10px; border-bottom: 2px solid #e2e8f0; text-align: right;">Total</th>
              </tr>
            </thead>
            <tbody>
              ${itemsHtml}
            </tbody>
            <tfoot>
              <tr>
                <td colspan="3" style="padding: 10px; text-align: right; font-weight: bold;">Subtotal:</td>
                <td style="padding: 10px; text-align: right;">$${Number(orderData.subtotal || 0).toFixed(2)}</td>
              </tr>
              <tr>
                <td colspan="3" style="padding: 10px; text-align: right; font-weight: bold;">Processing Fees:</td>
                <td style="padding: 10px; text-align: right;">$${Number(orderData.processingFees?.totalProcessingFee || 0).toFixed(2)}</td>
              </tr>
              <tr>
                <td colspan="3" style="padding: 10px; text-align: right; font-weight: bold; font-size: 16px; border-top: 2px solid #e2e8f0;">Grand Total:</td>
                <td style="padding: 10px; text-align: right; font-weight: bold; font-size: 16px; border-top: 2px solid #e2e8f0;">$${Number(orderData.totalAmount || 0).toFixed(2)}</td>
              </tr>
            </tfoot>
          </table>

          <p style="font-size: 14px; text-align: center; color: #64748b; margin-top: 30px;">
            If you have any questions regarding your order, please contact our support team.
          </p>
        </div>
      </div>
    `,
  };

  return await transporter.sendMail(mailOptions);
};

// Owner alert email whenever a new order is placed on COBRA
export const sendOwnerNewOrderEmail = async (orderData, overrideOwnerEmail) => {
  if (!smtpPass) {
    throw new Error(
      'SMTP_PASS is completely missing or empty in your backend .env file.',
    );
  }

  const ownerEmail =
    overrideOwnerEmail?.replace(/['"]/g, '').trim() || getOwnerEmail();

  if (!ownerEmail) {
    console.warn(
      '[Email Service] OWNER_EMAIL is not configured in .env; skipping owner new-order notification.',
    );
    return null;
  }

  const customerName =
    orderData.customer?.customerName || 'Unknown Customer';
  const divisionName =
    orderData.division?.divisionName || 'Unassigned Division';
  const shopperName =
    orderData.user?.name ||
    [orderData.user?.firstName, orderData.user?.lastName]
      .filter(Boolean)
      .join(' ') ||
    orderData.shippingAddress?.recipientName ||
    'Guest';
  const orderSource = orderData.orderSource || 'COBRA';
  const orderStatus = orderData.status || 'New';
  const orderDate = orderData.createdAt
    ? new Date(orderData.createdAt).toLocaleString('en-US', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    : new Date().toLocaleString('en-US');

  const shipTo = formatShippingAddressHtml(orderData.shippingAddress);
  const itemsHtml = buildItemsTableRowsHtml(orderData.items);

  const statusColorMap = {
    New: '#2563eb',
    Pending: '#d97706',
    Backorder: '#ea580c',
    Picked: '#4f46e5',
    Hold: '#e11d48',
  };
  const statusColor = statusColorMap[orderStatus] || '#334155';

  const flagsHtml = [
    orderData.isRushOrder
      ? `<span style="display: inline-block; padding: 3px 8px; border-radius: 4px; background-color: #fee2e2; color: #b91c1c; font-size: 11px; font-weight: bold; margin-left: 6px;">RUSH ORDER</span>`
      : '',
    orderData.isInternational
      ? `<span style="display: inline-block; padding: 3px 8px; border-radius: 4px; background-color: #e0f2fe; color: #0369a1; font-size: 11px; font-weight: bold; margin-left: 6px;">INTERNATIONAL</span>`
      : '',
  ]
    .filter(Boolean)
    .join('');

  const rushPrefix = orderData.isRushOrder ? '[RUSH] ' : '';

  const mailOptions = {
    from: `"COBRA Order Alerts" <${smtpUser}>`,
    to: ownerEmail,
    subject: `${rushPrefix}New Order on COBRA - #${orderData.orderNumber} (${customerName})`,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 650px; margin: 0 auto; color: #334155; border: 1px solid #e2e8f0; border-radius: 8px; overflow: hidden;">
        
        <!-- Header -->
        <div style="background-color: #0f172a; color: #ffffff; padding: 20px;">
          <p style="margin: 0; font-size: 11px; text-transform: uppercase; letter-spacing: 1px; color: #f59e0b; font-weight: bold;">New COBRA Order Alert</p>
          <h2 style="margin: 6px 0 0 0;">Order #${orderData.orderNumber}</h2>
          <p style="margin: 6px 0 0 0; font-size: 13px; color: #cbd5e1;">
            ${customerName} &bull; ${divisionName}
            ${orderData.legacyNumber ? ` &bull; Ref: ${orderData.legacyNumber}` : ''}
          </p>
        </div>

        <!-- Status Strip -->
        <div style="background-color: #f8fafc; padding: 12px 20px; border-bottom: 1px solid #e2e8f0; font-size: 13px;">
          <strong>Status:</strong>
          <span style="display: inline-block; padding: 3px 8px; border-radius: 4px; background-color: ${statusColor}; color: #ffffff; font-size: 11px; font-weight: bold; margin-left: 4px;">
            ${orderStatus}
          </span>
          <span style="margin-left: 12px;"><strong>Source:</strong> ${orderSource}</span>
          <span style="margin-left: 12px;"><strong>Type:</strong> ${orderData.orderType || 'WEBORD'}</span>
          ${flagsHtml}
        </div>

        <!-- Body -->
        <div style="padding: 20px;">
          <table style="width: 100%; margin-bottom: 20px; font-size: 14px;">
            <tr>
              <td style="vertical-align: top; width: 50%; padding-right: 10px;">
                <h4 style="margin: 0 0 6px 0; text-transform: uppercase; font-size: 12px; color: #64748b;">Ship To:</h4>
                <p style="margin: 0; line-height: 1.5;">${shipTo}</p>
              </td>
              <td style="vertical-align: top; width: 50%; text-align: right; padding-left: 10px;">
                <h4 style="margin: 0 0 6px 0; text-transform: uppercase; font-size: 12px; color: #64748b;">Order Metadata:</h4>
                <p style="margin: 0; line-height: 1.6;">
                  <strong>Placed:</strong> ${orderDate}<br/>
                  <strong>Shopper:</strong> ${shopperName}<br/>
                  <strong>Carrier:</strong> ${orderData.shippingDetails?.carrierType || 'Standard'}<br/>
                  <strong>Service:</strong> ${orderData.shippingDetails?.serviceCode || 'Standard'}
                </p>
              </td>
            </tr>
          </table>

          ${
            orderData.notes
              ? `<div style="background-color: #fffbeb; border: 1px solid #fde68a; border-radius: 6px; padding: 10px 12px; margin-bottom: 18px; font-size: 13px; color: #92400e;">
                  <strong>Order Notes:</strong> ${orderData.notes}
                </div>`
              : ''
          }

          <!-- Line Items Table -->
          <table style="width: 100%; border-collapse: collapse; font-size: 14px; margin-bottom: 20px;">
            <thead>
              <tr style="background-color: #f8fafc;">
                <th style="padding: 10px; border-bottom: 2px solid #e2e8f0; text-align: left;">Item Details</th>
                <th style="padding: 10px; border-bottom: 2px solid #e2e8f0; text-align: center;">Qty</th>
                <th style="padding: 10px; border-bottom: 2px solid #e2e8f0; text-align: right;">Price</th>
                <th style="padding: 10px; border-bottom: 2px solid #e2e8f0; text-align: right;">Total</th>
              </tr>
            </thead>
            <tbody>
              ${itemsHtml}
            </tbody>
            <tfoot>
              <tr>
                <td colspan="3" style="padding: 8px 10px; text-align: right; font-weight: bold;">Subtotal:</td>
                <td style="padding: 8px 10px; text-align: right;">$${Number(orderData.subtotal || 0).toFixed(2)}</td>
              </tr>
              <tr>
                <td colspan="3" style="padding: 8px 10px; text-align: right; font-weight: bold;">Shipping:</td>
                <td style="padding: 8px 10px; text-align: right;">$${Number(orderData.shippingDetails?.shippingCost || 0).toFixed(2)}</td>
              </tr>
              <tr>
                <td colspan="3" style="padding: 8px 10px; text-align: right; font-weight: bold;">Processing Fees:</td>
                <td style="padding: 8px 10px; text-align: right;">$${Number(orderData.processingFees?.totalProcessingFee || 0).toFixed(2)}</td>
              </tr>
              <tr>
                <td colspan="3" style="padding: 10px; text-align: right; font-weight: bold; font-size: 16px; border-top: 2px solid #e2e8f0;">Grand Total:</td>
                <td style="padding: 10px; text-align: right; font-weight: bold; font-size: 16px; border-top: 2px solid #e2e8f0;">$${Number(orderData.totalAmount || 0).toFixed(2)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    `,
  };

  return await transporter.sendMail(mailOptions);
};