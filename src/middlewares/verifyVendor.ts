import { getJwtSecret } from "../utils/config/jwtSecret";
import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import prisma from "../config/database";

export const verifyVendor = async (req: Request, res: Response, next: NextFunction): Promise<any> => {
  let token;

  if (
    req.headers.authorization &&
    req.headers.authorization.startsWith("Bearer")
  ) {
    try {
      token = req.headers.authorization.split(" ")[1];

      const decoded: any = jwt.verify(
        token,
        getJwtSecret()
      );

      // Account ids overlap between tables: only a vendor login may act as a vendor.
      if (decoded.role !== "vendor") {
        return res.status(401).json({
          status: false,
          msg: "Not authorized, token failed"
        });
      }

      const vendorId = decoded.id || decoded._id;
      const tokenRestaurantId = decoded.restaurant_id
        ? Number(decoded.restaurant_id)
        : null;
      
      const vendor = await prisma.vendors.findUnique({
        where: { id: Number(vendorId) },
        select: {
          id: true,
          f_name: true,
          l_name: true,
          phone: true,
          email: true,
          image: true,
          status: true,
        },
      });

      if (!vendor) {
        return res.status(401).json({
          status: false,
          msg: "Not authorized, vendor not found"
        });
      }

      if (vendor.status === false) {
        return res.status(401).json({
          status: false,
          msg: "Not authorized, account disabled"
        });
      }

      let restaurantId: number | null = null;
      if (tokenRestaurantId) {
        // Never trust JWT restaurant_id without ownership check (wrong outlet = wrong orders/earnings).
        const owned = await prisma.restaurants.findFirst({
          where: { id: BigInt(tokenRestaurantId), vendor_id: Number(vendor.id) },
          select: { id: true },
        });
        restaurantId = owned ? Number(owned.id) : null;
      }
      if (!restaurantId) {
        const restaurant = await prisma.restaurants.findFirst({
          where: { vendor_id: Number(vendor.id) },
          orderBy: { id: 'asc' },
          select: { id: true },
        });
        restaurantId = restaurant ? Number(restaurant.id) : null;
      }

      req.user = {
        ...vendor,
        id: vendor.id.toString(),
        restaurant_id: restaurantId,
      };
      
      return next();
    } catch (error) {
      console.error(error);
      return res.status(401).json({
        status: false,
        msg: "Not authorized, token failed"
      });
    }
  }

  if (!token) {
    return res.status(401).json({
      status: false,
      msg: "Not authorized, no token"
    });
  }
};
