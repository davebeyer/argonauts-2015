import { Request, Response, NextFunction } from 'express';

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
    if ((req.session as any).isAdmin) {
        next();
    } else {
        // Pass the attempted URL as a query param — survives session destruction
        const returnTo = encodeURIComponent(req.originalUrl);
        res.redirect(`/admin/login?returnTo=${returnTo}`);
    }
}
