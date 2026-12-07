import React, { useState, useEffect, useMemo } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useDispatch, useSelector } from 'react-redux';
import { motion, AnimatePresence } from 'framer-motion';
import {
  ArrowLeft,
  Edit,
  Building2,
  Loader2,
  AlertTriangle,
  RefreshCw,
  LayoutDashboard,
  Boxes,
  Cpu,
  Truck,
  DollarSign,
  Users,
  Layers,
  ChevronRight,
} from 'lucide-react';
import { toast } from 'sonner';

// Redux Actions
import { fetchDivisions, updateDivision } from '../store/slices/divisionSlice';
import { fetchUsers, updateUser } from '../store/slices/userSlice';
import { fetchInventory } from '../store/slices/inventorySlice';
import { fetchCustomers } from '../store/slices/customerSlice';
import { fetchTypePieces } from '../store/slices/typePieceSlice';
import { fetchReceivingLogs } from '../store/slices/receivingSlice';
// import { fetchRates } from '../store/slices/rateSlice';

// Components
import AddDivisionForm from '../components/division/AddDivisionForm';
import DivisionHeader from '../components/division-detail/DivisionHeader';
import DivisionKPIs from '../components/division-detail/DivisionKPIs';

// Tab Components
import OverviewTab from '../components/vendors/tabs/OverviewTab';
import InventoriesOfDivision from '../components/division/InventoriesOfDivision';
import ProcessingTab from '../components/vendors/tabs/ProcessingTab';
import RatesTab from '../components/vendors/tabs/RatesTab';
import CarrierTab from '../components/vendors/tabs/CarrierTab';
import TypePiece from '../components/division/TypePiecesOfDivision';
import StaffOfDivision from '../components/division/StaffOfDivision';

const TabComponents = {
  Overview: OverviewTab,
  Inventory: InventoriesOfDivision,
  Processing: ProcessingTab,
  Carrier: CarrierTab,
  Rates: RatesTab,
  Staff: StaffOfDivision,
  'Type Pieces': TypePiece,
};

const TAB_ICONS = {
  Overview: LayoutDashboard,
  Inventory: Boxes,
  Processing: Cpu,
  Carrier: Truck,
  Rates: DollarSign,
  Staff: Users,
  'Type Pieces': Layers,
};

const TABS = Object.keys(TabComponents);

export default function DivisionDetail() {
  const { divisionId } = useParams();
  const navigate = useNavigate();
  const dispatch = useDispatch();

  const [activeTab, setActiveTab] = useState('Overview');
  const [isRefreshing, setIsRefreshing] = useState(false);

  // --- Redux State Extraction ---
  const { items: divisions = [], status: divStatus } = useSelector(
    (state) => state.divisions || {},
  );
  const { items: users = [], status: userStatus } = useSelector(
    (state) => state.users || {},
  );
  const { items: inventory = [], status: invStatus } = useSelector(
    (state) => state.inventory || {},
  );
  const { items: customers = [], status: custStatus } = useSelector(
    (state) => state.customers || {},
  );
  const { currentCustomer: customer } = useSelector(
    (state) => state.customers || {},
  );

  const {
    items: allTypePieces = [],
    status: tpStatus,
    error: tpError,
  } = useSelector((state) => state.typePieces || {});
  const { items: allReceivingLogs = [], status: recStatus } = useSelector(
    (state) => state.receiving || {},
  );
  const { items: allRates = [] } = useSelector((state) => state.rates || {});

  // Fetch all relational data
  const loadAllData = () => {
    if (divStatus === 'idle' || divStatus === 'failed')
      dispatch(fetchDivisions());
    if (userStatus === 'idle' || userStatus === 'failed')
      dispatch(fetchUsers());
    if (invStatus === 'idle' || invStatus === 'failed')
      dispatch(fetchInventory());
    if (custStatus === 'idle' || custStatus === 'failed')
      dispatch(fetchCustomers());
    if (tpStatus === 'idle' || tpStatus === 'failed')
      dispatch(fetchTypePieces());
    if (recStatus === 'idle' || recStatus === 'failed')
      dispatch(fetchReceivingLogs());
  };

  const handleManualRefresh = async () => {
    setIsRefreshing(true);
    try {
      await Promise.allSettled([
        dispatch(fetchDivisions()).unwrap(),
        dispatch(fetchUsers()).unwrap(),
        dispatch(fetchInventory()).unwrap(),
        dispatch(fetchCustomers()).unwrap(),
        dispatch(fetchTypePieces()).unwrap(),
        dispatch(fetchReceivingLogs()).unwrap(),
      ]);
      toast.success('Division workspace synced.');
    } finally {
      setIsRefreshing(false);
    }
  };

  useEffect(() => {
    loadAllData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dispatch]);

  // --- Core Data Resolution ---
  const division = useMemo(() => {
    return divisions.find((d) => String(d._id) === String(divisionId));
  }, [divisions, divisionId]);

  const resolvedCustomer = useMemo(() => {
    if (customer) return customer;
    const divCustomerId = division?.customer?._id || division?.customer;
    if (!divCustomerId) return null;
    return (
      customers.find((c) => String(c._id) === String(divCustomerId)) ||
      division?.customer ||
      null
    );
  }, [customer, customers, division]);

  const orderPortalStaff = useMemo(
    () => users.filter((user) => user.portal === 'order'),
    [users],
  );

  // --- Relational Data Filtering ---
  const assignedStaff = useMemo(() => {
    if (!division) return [];
    return orderPortalStaff.filter((u) =>
      u.divisions?.some((d) => String(d._id || d) === String(division._id)),
    );
  }, [orderPortalStaff, division]);

  const divisionInventory = useMemo(() => {
    if (!division) return [];
    return inventory.filter(
      (inv) => String(inv.division?._id || inv.division) === String(division._id),
    );
  }, [inventory, division]);

  const divisionRates = useMemo(() => {
    if (!division) return [];
    return allRates.filter(
      (r) => String(r.division?._id || r.division) === String(division._id),
    );
  }, [allRates, division]);

  const customerTypePieces = useMemo(() => {
    if (!division || !division.customer) return [];
    const divCustomerId = division.customer?._id || division.customer;
    return allTypePieces.filter(
      (tp) => String(tp.customer?._id || tp.customer) === String(divCustomerId),
    );
  }, [allTypePieces, division]);

  const divisionReceivingLogs = useMemo(() => {
    if (!division) return [];
    return allReceivingLogs.filter(
      (log) => String(log.division?._id || log.division) === String(division._id),
    );
  }, [allReceivingLogs, division]);

  // --- Dynamic Derived Metrics ---
  const totalAssets = divisionInventory.length;
  const totalValuation = divisionInventory.reduce(
    (sum, item) => sum + (Number(item.price) || 0) * (Number(item.available) || 0),
    0,
  );
  const activeStaffCount = assignedStaff.length;

  const operationalScore = useMemo(() => {
    if (totalAssets === 0) return 100;
    const healthyItemsCount = divisionInventory.filter(
      (inv) => (Number(inv.available) || 0) > (Number(inv.min) || 0),
    ).length;
    return ((healthyItemsCount / totalAssets) * 100).toFixed(1);
  }, [divisionInventory, totalAssets]);

  const tabCounts = useMemo(
    () => ({
      Inventory: totalAssets,
      Staff: activeStaffCount,
      'Type Pieces': customerTypePieces.length,
    }),
    [totalAssets, activeStaffCount, customerTypePieces.length],
  );

  // Utility to format address cleanly
  const formatAddress = (address) => {
    if (!address || !address.line1) return 'No address provided';
    const street = address.line2
      ? `${address.line1}, ${address.line2}`
      : address.line1;
    return `${street}, ${address.city || ''}, ${address.state || ''} ${address.zip || ''}`
      .trim()
      .replace(/,\s*$/, '');
  };

  // --- Edit Form State & Handlers ---
  const INITIAL_FORM_STATE = {
    divisionName: '',
    divisionCode: '',
    tagName: '',
    managers: [],
    status: 'Active',
    customer: '',
    contactName: '',
    contactEmail: '',
    contactNumber: '',
    line1: '',
    line2: '',
    city: '',
    state: '',
    zip: '',
  };
  const [formData, setFormData] = useState(INITIAL_FORM_STATE);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Lock background page scroll while Edit modal is open
  useEffect(() => {
    document.body.style.overflow = isModalOpen ? 'hidden' : 'unset';
    return () => {
      document.body.style.overflow = 'unset';
    };
  }, [isModalOpen]);

  const openEditModal = () => {
    if (!division) return;
    setFormData({
      divisionName: division.divisionName || '',
      divisionCode: division.divisionCode || division.code || '',
      tagName: division.tagName || '',
      managers: assignedStaff.map((u) => String(u._id)),
      customer: division.customer?._id || division.customer || '',
      status: division.status || 'Active',
      contactName: division.contactName || '',
      contactEmail: division.contactEmail || '',
      contactNumber: division.contactNumber || '',
      line1: division.address?.line1 || '',
      line2: division.address?.line2 || '',
      city: division.address?.city || '',
      state: division.address?.state || '',
      zip: division.address?.zip || '',
    });
    setIsModalOpen(true);
  };

  const handleFormSubmit = async (e) => {
    e.preventDefault();
    if (!formData.divisionName || !formData.divisionCode || !formData.customer) {
      return toast.warning('Missing Data', {
        description: 'Name, Code, and Customer are required.',
      });
    }

    setIsSubmitting(true);
    const payload = {
      divisionName: formData.divisionName.trim(),
      divisionCode: formData.divisionCode.trim().toUpperCase(),
      tagName: (formData.tagName ?? division.tagName ?? '').trim(),
      customer: formData.customer,
      status: formData.status,
      contactName: formData.contactName?.trim() || undefined,
      contactEmail: formData.contactEmail?.trim().toLowerCase() || undefined,
      contactNumber: formData.contactNumber?.trim() || undefined,
      address: {
        line1: formData.line1?.trim() || undefined,
        line2: formData.line2?.trim() || undefined,
        city: formData.city?.trim() || undefined,
        state: formData.state?.trim() || undefined,
        zip: formData.zip?.trim() || undefined,
      },
    };

    const syncProcess = async () => {
      await dispatch(
        updateDivision({ id: division._id, divisionData: payload }),
      ).unwrap();

      const oldManagerIds = assignedStaff.map((u) => String(u._id));
      const newManagerIds = formData.managers;

      const usersToRemove = oldManagerIds.filter(
        (uid) => !newManagerIds.includes(uid),
      );
      const usersToAdd = newManagerIds.filter(
        (uid) => !oldManagerIds.includes(uid),
      );

      const removePromises = usersToRemove.map(async (userId) => {
        const user = orderPortalStaff.find((u) => String(u._id) === userId);
        if (user) {
          const updatedDivs = (user.divisions || [])
            .map((d) => String(d._id || d))
            .filter((dId) => dId !== String(division._id));
          return dispatch(
            updateUser({ id: userId, userData: { divisions: updatedDivs } }),
          ).unwrap();
        }
      });

      const addPromises = usersToAdd.map(async (userId) => {
        const user = orderPortalStaff.find((u) => String(u._id) === userId);
        if (user) {
          const currentDivs = (user.divisions || []).map((d) =>
            String(d._id || d),
          );
          const updatedDivs = [
            ...new Set([...currentDivs, String(division._id)]),
          ];
          return dispatch(
            updateUser({ id: userId, userData: { divisions: updatedDivs } }),
          ).unwrap();
        }
      });

      await Promise.all([...removePromises, ...addPromises]);
      dispatch(fetchUsers());
    };

    try {
      const actionPromise = syncProcess();
      toast.promise(actionPromise, {
        loading: 'Saving updates...',
        success: 'Profile updated successfully.',
        error: 'Failed to update.',
      });
      await actionPromise;
      setIsModalOpen(false);
    } catch (err) {
      console.error('Form Submit Error:', err);
    } finally {
      setIsSubmitting(false);
    }
  };

  // --- Render Handlers ---
  const isGlobalLoading = [
    divStatus,
    userStatus,
    invStatus,
    custStatus,
    tpStatus,
    recStatus,
  ].some((s) => s === 'idle' || s === 'loading');
  const hasGlobalError = [
    divStatus,
    userStatus,
    invStatus,
    custStatus,
    tpStatus,
    recStatus,
  ].some((s) => s === 'failed');

  if (hasGlobalError && !isGlobalLoading) {
    return (
      <div className="h-full flex items-center justify-center min-h-[65vh] px-4">
        <div className="bg-white/80 backdrop-blur-2xl p-8 sm:p-10 rounded-[2rem] text-center shadow-xl border border-red-200/80 max-w-md w-full">
          <div className="w-14 h-14 rounded-2xl bg-red-50 border border-red-100 flex items-center justify-center mx-auto mb-4">
            <AlertTriangle className="text-red-500" size={28} />
          </div>
          <h2 className="text-slate-900 text-lg font-black tracking-tight mb-1.5">
            Workspace Sync Failed
          </h2>
          <p className="text-slate-500 text-xs font-medium mb-6 leading-relaxed">
            {tpError || 'Check your database connection and try again.'}
          </p>
          <button
            onClick={loadAllData}
            className="inline-flex items-center justify-center gap-2 px-6 py-3 bg-slate-900 hover:bg-slate-800 text-brand-gold rounded-xl text-xs font-black uppercase tracking-widest shadow-md transition-all active:scale-95"
          >
            <RefreshCw size={14} /> Retry Connection
          </button>
        </div>
      </div>
    );
  }

  if (isGlobalLoading) {
    return (
      <div className="h-full flex flex-col justify-center items-center min-h-[65vh] gap-4 px-4">
        <div className="w-14 h-14 rounded-2xl bg-slate-950 text-brand-gold flex items-center justify-center shadow-lg border border-brand-gold/20">
          <Loader2 className="animate-spin" size={26} />
        </div>
        <div className="text-center">
          <p className="text-xs font-black text-slate-800 uppercase tracking-[0.2em]">
            Compiling Division Workspace
          </p>
          <p className="text-[11px] font-medium text-slate-400 mt-1">
            Loading inventory, carriers, staff, and analytics...
          </p>
        </div>
      </div>
    );
  }

  if (!division && divStatus === 'succeeded') {
    return (
      <div className="h-full flex flex-col justify-center items-center min-h-[65vh] gap-4 px-4">
        <div className="bg-white/80 backdrop-blur-2xl p-8 sm:p-10 rounded-[2rem] text-center shadow-lg border border-slate-200/80 max-w-md w-full">
          <div className="w-14 h-14 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto mb-4">
            <Building2 size={28} />
          </div>
          <h2 className="text-lg font-black text-slate-800 uppercase tracking-tight">
            Division Not Found
          </h2>
          <p className="text-xs font-medium text-slate-500 mt-1 mb-6">
            This division may have been removed or you may not have access to
            it.
          </p>
          <button
            onClick={() => navigate(-1)}
            className="inline-flex items-center gap-2 px-6 py-2.5 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-black uppercase tracking-widest transition-all"
          >
            <ArrowLeft size={14} /> Go Back
          </button>
        </div>
      </div>
    );
  }

  if (!division) return null;

  const ActiveTabComponent = TabComponents[activeTab] || TabComponents.Overview;
  const parentBrandName =
    division.customer?.customerName || resolvedCustomer?.customerName || null;

  return (
    <div className="h-full flex flex-col gap-5 max-w-[1520px] mx-auto pb-12 px-4 sm:px-6 box-border animate-fade-in">
      {/* 1. Top Command & Breadcrumb Bar */}
      <div className="flex flex-wrap items-center justify-between bg-white/60 p-3 sm:px-4 rounded-2xl border border-white/80 backdrop-blur-2xl transition-all duration-300 gap-3 shadow-sm">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            onClick={() => navigate(-1)}
            className="inline-flex items-center gap-2 px-3 py-2 text-slate-600 hover:text-slate-950 transition-colors duration-200 shrink-0 rounded-xl bg-white/70 hover:bg-white border border-slate-200/70 shadow-2xs"
          >
            <ArrowLeft size={15} />
            <span className="text-[11px] font-black uppercase tracking-widest hidden sm:inline">
              Back
            </span>
          </button>

          {/* Subtle Breadcrumb Context */}
          <div className="hidden md:flex items-center gap-1.5 text-xs font-bold text-slate-400 min-w-0 pl-1">
            {parentBrandName && (
              <>
                <span className="truncate max-w-[180px] text-slate-500">
                  {parentBrandName}
                </span>
                <ChevronRight size={13} className="shrink-0 text-slate-300" />
              </>
            )}
            <span className="truncate max-w-[240px] font-black text-slate-800">
              {division.divisionName}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleManualRefresh}
            disabled={isRefreshing}
            title="Sync division data"
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 bg-white/80 hover:bg-white text-slate-600 hover:text-slate-900 rounded-xl text-[11px] font-black uppercase tracking-widest border border-slate-200/80 shadow-2xs transition-all active:scale-95 disabled:opacity-60"
          >
            <RefreshCw
              size={13}
              className={isRefreshing ? 'animate-spin text-brand-gold' : ''}
            />
            <span className="hidden sm:inline">Sync</span>
          </button>

          <button
            onClick={openEditModal}
            className="inline-flex items-center gap-1.5 px-4 sm:px-5 py-2.5 bg-slate-900 hover:bg-slate-800 text-brand-gold rounded-xl text-[11px] font-black uppercase tracking-widest shadow-md transition-all active:scale-95"
          >
            <Edit size={13} /> Edit Profile
          </button>
        </div>
      </div>

      <div className="flex flex-col xl:flex-row gap-6 items-start">
        {/* 2. Left Sidebar: Sticky Identity Card */}
        <div className="w-full xl:w-[340px] shrink-0 min-w-0 xl:sticky xl:top-6">
          <DivisionHeader division={division} formatAddress={formatAddress} />
        </div>

        {/* 3. Main Content Area */}
        <div className="flex-1 w-full min-w-0 space-y-5">
          {/* Top KPI Row */}
          <DivisionKPIs
            totalAssets={totalAssets}
            activeStaffCount={activeStaffCount}
            totalValuation={totalValuation}
          />

          {/* Interactive Tab Switcher with Icons, Counts & Motion Pill */}
          <div className="overflow-x-auto scrollbar-hide -mx-4 px-4 sm:mx-0 sm:px-0">
            <div className="inline-flex flex-nowrap sm:flex-wrap items-center gap-1.5 bg-white/60 p-1.5 rounded-2xl border border-white/80 shadow-sm backdrop-blur-xl min-w-max sm:min-w-0">
              {TABS.map((tab) => {
                const Icon = TAB_ICONS[tab] || LayoutDashboard;
                const isActive = activeTab === tab;
                const count = tabCounts[tab];

                return (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setActiveTab(tab)}
                    className={`relative px-4 py-2.5 rounded-xl text-[11px] font-black uppercase tracking-wider transition-colors whitespace-nowrap flex items-center gap-2 ${
                      isActive
                        ? 'text-white'
                        : 'text-slate-500 hover:text-slate-900 hover:bg-white/70'
                    }`}
                  >
                    {isActive && (
                      <motion.span
                        layoutId="divisionActiveTabPill"
                        transition={{
                          type: 'spring',
                          stiffness: 380,
                          damping: 30,
                        }}
                        className="absolute inset-0 bg-slate-900 rounded-xl shadow-md"
                      />
                    )}
                    <span className="relative z-10 inline-flex items-center gap-2">
                      <Icon
                        size={13}
                        className={
                          isActive ? 'text-brand-gold' : 'text-slate-400'
                        }
                      />
                      <span>{tab}</span>
                      {count !== undefined && (
                        <span
                          className={`text-[9px] font-black px-1.5 py-0.5 rounded-md leading-none ${
                            isActive
                              ? 'bg-white/15 text-brand-gold'
                              : 'bg-slate-200/80 text-slate-600'
                          }`}
                        >
                          {count}
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Dynamic Tab Content Canvas */}
          <div className="bg-white/75 backdrop-blur-2xl border border-white/90 p-5 sm:p-6 md:p-8 rounded-[2rem] min-h-[420px] shadow-[0_10px_35px_rgba(15,23,42,0.04)] transition-all duration-300">
            <AnimatePresence mode="wait">
              <motion.div
                key={activeTab}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.18 }}
              >
                <ActiveTabComponent
                  divisionData={division}
                  division={division}
                  customer={resolvedCustomer}
                  inventory={divisionInventory}
                  staff={assignedStaff}
                  rates={divisionRates}
                  typePieces={customerTypePieces}
                  receivingLogs={divisionReceivingLogs}
                  totalAssets={totalAssets}
                  totalValuation={totalValuation}
                  operationalScore={operationalScore}
                  setRates={() => console.warn('Dispatch actions via Redux')}
                  setDivisions={() => console.warn('Dispatch actions via Redux')}
                  customerData={division.customer}
                />
              </motion.div>
            </AnimatePresence>
          </div>
        </div>
      </div>

      {/* --- Edit Division Modal --- */}
      <AnimatePresence>
        {isModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm"
              onClick={() => !isSubmitting && setIsModalOpen(false)}
            />
            <motion.div
              initial={{ scale: 0.96, opacity: 0, y: 16 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.96, opacity: 0, y: 16 }}
              transition={{ type: 'spring', damping: 28, stiffness: 300 }}
              className="relative w-full max-w-5xl max-h-[90vh] overflow-y-auto custom-scrollbar bg-white/95 backdrop-blur-2xl border border-white rounded-[2.5rem] shadow-2xl"
            >
              <AddDivisionForm
                newDivision={formData}
                setNewDivision={setFormData}
                onSubmit={handleFormSubmit}
                staffList={orderPortalStaff}
                customersList={customers}
                isSubmitting={isSubmitting}
                onCancel={() => setIsModalOpen(false)}
              />
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}