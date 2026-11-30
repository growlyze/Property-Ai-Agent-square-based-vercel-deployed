import { PrismaClient, VendorPayment, Prisma } from '@prisma/client';

const prisma = new PrismaClient();

/**
 * Vendor payouts.
 *
 * Square collects money from tenants but has no Connect-style transfer to a
 * third party, so vendors are paid outside the platform (bank transfer, check,
 * payroll). Initiating a payout records a PENDING VendorPayment for the work
 * order's assigned vendor; an operator then approves it (PAID) through
 * /api/payments/vendor-payments/:id/approve once the money has been sent.
 */
class VendorPaymentService {
  async initiatePayment(workOrderId: string): Promise<VendorPayment> {
    const workOrder = await prisma.workOrder.findUnique({
      where: { id: workOrderId },
      include: {
        WorkOrderAssignment: { include: { Vendor: true } },
        CostEstimation: true,
        MaintenanceRequest: { select: { actualCost: true, estimatedCost: true } },
        VendorPayment: { where: { status: { in: ['PENDING', 'APPROVED', 'PAID'] } }, select: { id: true } },
      },
    });

    if (!workOrder) {
      throw new Error('Work order not found');
    }

    const assignment = workOrder.WorkOrderAssignment[0];
    if (!assignment) {
      throw new Error('Work order is not assigned to a vendor');
    }

    if (workOrder.VendorPayment.length > 0) {
      throw new Error('A payout for this work order already exists');
    }

    const amount =
      workOrder.MaintenanceRequest?.actualCost ??
      workOrder.CostEstimation?.estimatedCost ??
      workOrder.MaintenanceRequest?.estimatedCost ??
      0;
    if (!amount) {
      throw new Error('Work order does not have a cost to pay out');
    }

    return prisma.vendorPayment.create({
      data: {
        workOrderId,
        vendorId: assignment.Vendor.id,
        amount,
        status: 'PENDING',
      },
    });
  }

  /**
   * Payment history for a vendor.
   *
   * @param vendorId         The vendor whose payments to return.
   * @param managerUserId    Optional PROPERTY_MANAGER / OWNER scope. When set,
   *                         the result is restricted to payments whose work
   *                         order belongs to a rental this user manages or owns,
   *                         so a manager can never read another manager's
   *                         payouts. Omit for ADMIN (full history).
   */
  async getPaymentHistory(vendorId: string, managerUserId?: string): Promise<VendorPayment[]> {
    const where: Prisma.VendorPaymentWhereInput = { vendorId };

    if (managerUserId) {
      // WorkOrder -> MaintenanceRequest -> Rental -> (managerId | ownerId)
      where.WorkOrder = {
        MaintenanceRequest: {
          Rental: {
            OR: [{ managerId: managerUserId }, { ownerId: managerUserId }],
          },
        },
      };
    }

    return prisma.vendorPayment.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });
  }
}

export const vendorPaymentService = new VendorPaymentService();