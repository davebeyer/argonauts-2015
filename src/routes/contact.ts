import { loadSiteConfig } from '../config/siteConfig';
import { Router, Request, Response } from 'express';
import nodemailer from 'nodemailer';

function siteSuffix(): string {
    return ' | ' + (loadSiteConfig().siteName || "Dave's Gaze");
}

const router = Router();

router.get('/', (_req: Request, res: Response) => {
    res.render('contact', {
        title:       `Contact${siteSuffix()}`,
        description: "Get in touch with Dave for prints, commissions, or collaborations.",
    });
});

router.post('/', async (req: Request, res: Response) => {
    const { name, email, subject, message } = req.body as Record<string, string>;

    if (!name || !email || !message) {
        req.flash('error', 'Please fill in all required fields.');
        return res.redirect('/contact');
    }

    try {
        const transporter = nodemailer.createTransport({
            host:   process.env.SMTP_HOST || 'smtp.gmail.com',
            port:   parseInt(process.env.SMTP_PORT || '587'),
            secure: false,
            auth: {
                user: process.env.SMTP_USER,
                pass: process.env.SMTP_PASS,
            },
        });

        await transporter.sendMail({
            from:    `"Dave's Gaze Contact" <${process.env.SMTP_USER}>`,
            to:      process.env.CONTACT_EMAIL,
            replyTo: email,
            subject: 'Contact Form: ' + (subject || 'New Message') + ' - from ' + name,
            html:    '<h2>New Contact Form Submission</h2>'
                         + '<p><strong>Name:</strong> ' + name + '</p>'
                         + '<p><strong>Email:</strong> ' + email + '</p>'
                         + '<p><strong>Subject:</strong> ' + (subject || 'N/A') + '</p>'
                         + '<p><strong>Message:</strong></p>'
                         + '<p>' + message.replace(/\n/g, '<br>') + '</p>',
        });

        req.flash('success', 'Thank you! Your message has been sent.');
        res.redirect('/contact');
    } catch (err) {
        console.error('Email error:', err);
        req.flash('error', 'Sorry, there was an error sending your message.');
        res.redirect('/contact');
    }
});

export default router;
