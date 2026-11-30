import { PrismaClient, Transaction, VendorPayment, TransactionStatus, PaymentStatus } from '@prisma/client';

const prisma = new PrismaClient();

/**
 * Manual approval of ledger transactions and vendor payouts.
 *
 * Card payments, refunds and invoices are handled by Square in
 * services/square/squarePayments.service.ts.
 */
export const paymentService = {
  approveTransaction: async (transactionId: string, userId: string): Promise<Transaction> => {
    const transaction = await prisma.transaction.findUnique({ where: { id: transactionId } });

    if (!transaction) {
      throw new Error('Transaction not found');
    }

    if (transaction.status !== TransactionStatus.PENDING) {
      throw new Error('Transaction is not pending approval');
    }

    return prisma.transaction.update({
      where: { id: transactionId },
      data: {
        status: TransactionStatus.COMPLETED,
        approvedById: userId,
      },
    });
  },

  rejectTransaction: async (transactionId: string, userId: string): Promise<Transaction> => {
    const transaction = await prisma.transaction.findUnique({ where: { id: transactionId } });

    if (!transaction) {
      throw new Error('Transaction not found');
    }

    if (transaction.status !== TransactionStatus.PENDING) {
      throw new Error('Transaction is not pending approval');
    }

    return prisma.transaction.update({
      where: { id: transactionId },
      data: {
        status: TransactionStatus.FAILED,
        approvedById: userId,
      },
    });
  },

  approveVendorPayment: async (vendorPaymentId: string, userId: string): Promise<VendorPayment> => {
    const vendorPayment = await prisma.vendorPayment.findUnique({ where: { id: vendorPaymentId } });

    if (!vendorPayment) {
      throw new Error('Vendor payment not found');
    }

    if (vendorPayment.status !== PaymentStatus.PENDING) {
      throw new Error('Vendor payment is not pending approval');
    }

    return prisma.vendorPayment.update({
      where: { id: vendorPaymentId },
      data: {
        status: PaymentStatus.PAID,
        approvedById: userId,
      },
    });
  },

  rejectVendorPayment: async (vendorPaymentId: string, userId: string): Promise<VendorPayment> => {
    const vendorPayment = await prisma.vendorPayment.findUnique({ where: { id: vendorPaymentId } });

    if (!vendorPayment) {
      throw new Error('Vendor payment not found');
    }

    if (vendorPayment.status !== PaymentStatus.PENDING) {
      throw new Error('Vendor payment is not pending approval');
    }

    return prisma.vendorPayment.update({
      where: { id: vendorPaymentId },
      data: {
        status: PaymentStatus.FAILED,
        approvedById: userId,
      },
    });
  },

  getPendingTransactions: async (userId: string): Promise<Transaction[]> => {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: { rentalsOwned: true } // Changed from 'RentalOwner' to 'rentalsOwned'
    });

    if (!user) {
      throw new Error('User not found');
    }

    const rentalIds = user.rentalsOwned.map((rental: any) => rental.id); // Changed from 'RentalOwner' to 'rentalsOwned' and added type annotation

    return prisma.transaction.findMany({
      where: {
        status: TransactionStatus.PENDING,
        Lease: {
          Rental: {
            id: {
              in: rentalIds
            }
          }
        }
      },
      include: {
        Lease: {
          include: {
            Rental: true,
            User: true
          }
        }
      },
      orderBy: {
        createdAt: 'desc'
      }
    });
  },

  getPendingVendorPayments: async (userId: string): Promise<VendorPayment[]> => {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: { rentalsOwned: true } // Changed from 'RentalOwner' to 'rentalsOwned'
    });

    if (!user) {
      throw new Error('User not found');
    }

    const rentalIds = user.rentalsOwned.map((rental: any) => rental.id); // Changed from 'RentalOwner' to 'rentalsOwned' and added type annotation

    return prisma.vendorPayment.findMany({
      where: {
        status: PaymentStatus.PENDING,
        WorkOrder: { // Changed from 'workOrder' to 'WorkOrder'
          MaintenanceRequest: { // Changed from 'maintenanceRequest' to 'MaintenanceRequest'
            rentalId: {
              in: rentalIds
            }
          }
        }
      },
      include: {
        WorkOrder: { // Changed from 'workOrder' to 'WorkOrder'
          include: {
            MaintenanceRequest: { // Changed from 'maintenanceRequest' to 'MaintenanceRequest'
              include: {
                Rental: true
              }
            }
          }
        },
        Vendor: true // Changed from 'vendor' to 'Vendor'
      },
      orderBy: {
        createdAt: 'desc'
      }
    });
  }
};
