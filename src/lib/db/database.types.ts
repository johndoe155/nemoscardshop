/**
 * Hand-maintained subset of the Supabase generated types for the `public` schema.
 *
 * Regenerate after changing `supabase/migrations/*.sql` with:
 *   npm run db:types
 * (then re-add the `Json` helper if the generator drops it). Kept in sync with the migration by
 * the column comments there — every table below exists in `0001_init.sql`.
 */

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export interface Database {
  public: {
    Tables: {
      orders: {
        Row: {
          id: string;
          order_number: string;
          lookup_token: string;
          status: Database["public"]["Enums"]["order_status"];
          payment_status: Database["public"]["Enums"]["payment_status"];
          email: string;
          customer_name: string;
          phone: string | null;
          ship_to: Json;
          country: string;
          subtotal_cents: number;
          shipping_cents: number;
          tax_cents: number;
          total_cents: number;
          currency: string;
          stripe_session_id: string | null;
          stripe_payment_intent_id: string | null;
          stripe_charge_id: string | null;
          shipping_carrier: string | null;
          tracking_number: string | null;
          tracking_url: string | null;
          notes: string | null;
          production_due_at: string | null;
          shipped_at: string | null;
          delivered_at: string | null;
          quoted_total_cents: number | null;
          stripe_amount_cents: number | null;
          refunded_cents: number;
          cancelled_at: string | null;
          label_url: string | null;
          label_cents: number | null;
          label_purchased_at: string | null;
          shippo_shipment_id: string | null;
          shippo_transaction_id: string | null;
          artwork_purge_after: string | null;
          artwork_purged_at: string | null;
          /** True while a human must clear this order before production (amount mismatch, oversold stock). */
          review_required: boolean;
          review_reason: string | null;
          /** Stripe dispute id once a cardholder has challenged this payment. */
          dispute_id: string | null;
          /** Stripe dispute status, verbatim (needs_response, under_review, won, lost, …). */
          dispute_status: string | null;
          disputed_at: string | null;
          /** Set when Stripe reported that a refund for this order failed. */
          refund_failed_at: string | null;
          refund_failure_reason: string | null;
          consent: Json;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          order_number: string;
          lookup_token: string;
          status?: Database["public"]["Enums"]["order_status"];
          payment_status?: Database["public"]["Enums"]["payment_status"];
          email: string;
          customer_name: string;
          phone?: string | null;
          ship_to: Json;
          country: string;
          subtotal_cents: number;
          shipping_cents: number;
          tax_cents: number;
          total_cents: number;
          currency?: string;
          stripe_session_id?: string | null;
          stripe_payment_intent_id?: string | null;
          stripe_charge_id?: string | null;
          shipping_carrier?: string | null;
          tracking_number?: string | null;
          tracking_url?: string | null;
          notes?: string | null;
          production_due_at?: string | null;
          shipped_at?: string | null;
          delivered_at?: string | null;
          quoted_total_cents?: number | null;
          stripe_amount_cents?: number | null;
          refunded_cents?: number;
          cancelled_at?: string | null;
          label_url?: string | null;
          label_cents?: number | null;
          label_purchased_at?: string | null;
          shippo_shipment_id?: string | null;
          shippo_transaction_id?: string | null;
          artwork_purge_after?: string | null;
          artwork_purged_at?: string | null;
          review_required?: boolean;
          review_reason?: string | null;
          dispute_id?: string | null;
          dispute_status?: string | null;
          disputed_at?: string | null;
          refund_failed_at?: string | null;
          refund_failure_reason?: string | null;
          consent: Json;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          order_number?: string;
          lookup_token?: string;
          status?: Database["public"]["Enums"]["order_status"];
          payment_status?: Database["public"]["Enums"]["payment_status"];
          email?: string;
          customer_name?: string;
          phone?: string | null;
          ship_to?: Json;
          country?: string;
          subtotal_cents?: number;
          shipping_cents?: number;
          tax_cents?: number;
          total_cents?: number;
          currency?: string;
          stripe_session_id?: string | null;
          stripe_payment_intent_id?: string | null;
          stripe_charge_id?: string | null;
          shipping_carrier?: string | null;
          tracking_number?: string | null;
          tracking_url?: string | null;
          notes?: string | null;
          production_due_at?: string | null;
          shipped_at?: string | null;
          delivered_at?: string | null;
          quoted_total_cents?: number | null;
          stripe_amount_cents?: number | null;
          refunded_cents?: number;
          cancelled_at?: string | null;
          label_url?: string | null;
          label_cents?: number | null;
          label_purchased_at?: string | null;
          shippo_shipment_id?: string | null;
          shippo_transaction_id?: string | null;
          artwork_purge_after?: string | null;
          artwork_purged_at?: string | null;
          review_required?: boolean;
          review_reason?: string | null;
          dispute_id?: string | null;
          dispute_status?: string | null;
          disputed_at?: string | null;
          refund_failed_at?: string | null;
          refund_failure_reason?: string | null;
          consent?: Json;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      order_items: {
        Row: {
          id: string;
          order_id: string;
          line_no: number;
          finish: string;
          sub_finish: string | null;
          slab: string;
          quantity: number;
          unit_price_cents: number;
          total_cents: number;
          title: string;
          artwork_asset_id: string | null;
          artwork: Json | null;
        };
        Insert: {
          id?: string;
          order_id: string;
          line_no: number;
          finish: string;
          sub_finish?: string | null;
          slab: string;
          quantity: number;
          unit_price_cents: number;
          total_cents: number;
          title: string;
          artwork_asset_id?: string | null;
          artwork?: Json | null;
        };
        Update: {
          id?: string;
          order_id?: string;
          line_no?: number;
          finish?: string;
          sub_finish?: string | null;
          slab?: string;
          quantity?: number;
          unit_price_cents?: number;
          total_cents?: number;
          title?: string;
          artwork_asset_id?: string | null;
          artwork?: Json | null;
        };
        Relationships: [];
      };
      order_events: {
        Row: {
          id: string;
          order_id: string;
          type: string;
          label: string | null;
          description: string | null;
          source: Database["public"]["Enums"]["event_source"];
          actor_admin_id: string | null;
          carrier_status: string | null;
          dedupe_key: string;
          metadata: Json | null;
          occurred_at: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          order_id: string;
          type: string;
          label?: string | null;
          description?: string | null;
          source?: Database["public"]["Enums"]["event_source"];
          actor_admin_id?: string | null;
          carrier_status?: string | null;
          dedupe_key: string;
          metadata?: Json | null;
          occurred_at?: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          order_id?: string;
          type?: string;
          label?: string | null;
          description?: string | null;
          source?: Database["public"]["Enums"]["event_source"];
          actor_admin_id?: string | null;
          carrier_status?: string | null;
          dedupe_key?: string;
          metadata?: Json | null;
          occurred_at?: string;
          created_at?: string;
        };
        Relationships: [];
      };
      artwork_assets: {
        Row: {
          id: string;
          storage_bucket: string;
          storage_path: string;
          original_filename: string | null;
          content_type: string | null;
          size_bytes: number | null;
          source_kind: Database["public"]["Enums"]["artwork_source"];
          source_url: string | null;
          nft_contract: string | null;
          nft_token_id: string | null;
          nft_collection: string | null;
          nft_name: string | null;
          nft_chain: string | null;
          nft_metadata: Json | null;
          nft_lookup_at: string | null;
          width: number | null;
          height: number | null;
          status: Database["public"]["Enums"]["artwork_status"];
          order_id: string | null;
          reserved_session_id: string | null;
          reserved_at: string | null;
          artwork_purged_at: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          storage_bucket: string;
          storage_path: string;
          original_filename?: string | null;
          content_type?: string | null;
          size_bytes?: number | null;
          source_kind: Database["public"]["Enums"]["artwork_source"];
          source_url?: string | null;
          nft_contract?: string | null;
          nft_token_id?: string | null;
          nft_collection?: string | null;
          nft_name?: string | null;
          nft_chain?: string | null;
          nft_metadata?: Json | null;
          nft_lookup_at?: string | null;
          width?: number | null;
          height?: number | null;
          status?: Database["public"]["Enums"]["artwork_status"];
          order_id?: string | null;
          reserved_session_id?: string | null;
          reserved_at?: string | null;
          artwork_purged_at?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          storage_bucket?: string;
          storage_path?: string;
          original_filename?: string | null;
          content_type?: string | null;
          size_bytes?: number | null;
          source_kind?: Database["public"]["Enums"]["artwork_source"];
          source_url?: string | null;
          nft_contract?: string | null;
          nft_token_id?: string | null;
          nft_collection?: string | null;
          nft_name?: string | null;
          nft_chain?: string | null;
          nft_metadata?: Json | null;
          nft_lookup_at?: string | null;
          width?: number | null;
          height?: number | null;
          status?: Database["public"]["Enums"]["artwork_status"];
          order_id?: string | null;
          reserved_session_id?: string | null;
          reserved_at?: string | null;
          artwork_purged_at?: string | null;
          created_at?: string;
        };
        Relationships: [];
      };
      partnership_inquiries: {
        Row: {
          id: string;
          project_name: string;
          collection_size: string;
          intended_use: string;
          budget_range: string;
          timeline: string;
          collection_link: string | null;
          email: string;
          x_handle: string | null;
          message: string | null;
          status: Database["public"]["Enums"]["inquiry_status"];
          notes: string | null;
          ip_hash: string | null;
          user_agent: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          project_name: string;
          collection_size: string;
          intended_use: string;
          budget_range: string;
          timeline: string;
          collection_link?: string | null;
          email: string;
          x_handle?: string | null;
          message?: string | null;
          status?: Database["public"]["Enums"]["inquiry_status"];
          notes?: string | null;
          ip_hash?: string | null;
          user_agent?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          project_name?: string;
          collection_size?: string;
          intended_use?: string;
          budget_range?: string;
          timeline?: string;
          collection_link?: string | null;
          email?: string;
          x_handle?: string | null;
          message?: string | null;
          status?: Database["public"]["Enums"]["inquiry_status"];
          notes?: string | null;
          ip_hash?: string | null;
          user_agent?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      email_subscribers: {
        Row: {
          id: string;
          email: string;
          status: Database["public"]["Enums"]["subscriber_status"];
          confirm_token_hash: string | null;
          confirm_token_expires_at: string | null;
          confirmed_at: string | null;
          unsubscribed_at: string | null;
          consent_source: string | null;
          consent_ip_hash: string | null;
          consent_user_agent: string | null;
          provider: string | null;
          provider_synced_at: string | null;
          unsubscribe_token_hash: string | null;
          unsubscribe_source: string | null;
          provider_sync_error: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          email: string;
          status?: Database["public"]["Enums"]["subscriber_status"];
          confirm_token_hash?: string | null;
          confirm_token_expires_at?: string | null;
          confirmed_at?: string | null;
          unsubscribed_at?: string | null;
          consent_source?: string | null;
          consent_ip_hash?: string | null;
          consent_user_agent?: string | null;
          provider?: string | null;
          provider_synced_at?: string | null;
          unsubscribe_token_hash?: string | null;
          unsubscribe_source?: string | null;
          provider_sync_error?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          email?: string;
          status?: Database["public"]["Enums"]["subscriber_status"];
          confirm_token_hash?: string | null;
          confirm_token_expires_at?: string | null;
          confirmed_at?: string | null;
          unsubscribed_at?: string | null;
          consent_source?: string | null;
          consent_ip_hash?: string | null;
          consent_user_agent?: string | null;
          provider?: string | null;
          provider_synced_at?: string | null;
          unsubscribe_token_hash?: string | null;
          unsubscribe_source?: string | null;
          provider_sync_error?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      contact_messages: {
        Row: {
          id: string;
          name: string;
          email: string;
          order_number: string | null;
          subject: string | null;
          message: string;
          status: Database["public"]["Enums"]["message_status"];
          notes: string | null;
          ip_hash: string | null;
          user_agent: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          name: string;
          email: string;
          order_number?: string | null;
          subject?: string | null;
          message: string;
          status?: Database["public"]["Enums"]["message_status"];
          notes?: string | null;
          ip_hash?: string | null;
          user_agent?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          name?: string;
          email?: string;
          order_number?: string | null;
          subject?: string | null;
          message?: string;
          status?: Database["public"]["Enums"]["message_status"];
          notes?: string | null;
          ip_hash?: string | null;
          user_agent?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      gallery_items: {
        Row: {
          id: string;
          title: string;
          collection: string;
          finish: string;
          sub_finish: string | null;
          type: "1/1" | "batch";
          media_kind: "image" | "video";
          storage_bucket: string | null;
          storage_path: string | null;
          media_url: string | null;
          poster_path: string | null;
          quote: string | null;
          commissioner: string | null;
          price_label: string | null;
          year: number | null;
          published: boolean;
          sort_order: number;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          title: string;
          collection: string;
          finish: string;
          sub_finish?: string | null;
          type: "1/1" | "batch";
          media_kind: "image" | "video";
          storage_bucket?: string | null;
          storage_path?: string | null;
          media_url?: string | null;
          poster_path?: string | null;
          quote?: string | null;
          commissioner?: string | null;
          price_label?: string | null;
          year?: number | null;
          published?: boolean;
          sort_order?: number;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          title?: string;
          collection?: string;
          finish?: string;
          sub_finish?: string | null;
          type?: "1/1" | "batch";
          media_kind?: "image" | "video";
          storage_bucket?: string | null;
          storage_path?: string | null;
          media_url?: string | null;
          poster_path?: string | null;
          quote?: string | null;
          commissioner?: string | null;
          price_label?: string | null;
          year?: number | null;
          published?: boolean;
          sort_order?: number;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      inventory_items: {
        Row: {
          id: string;
          sku: string;
          title: string;
          stock: number;
          reserved: number;
          price_cents: number;
          published: boolean;
          waitlist_open: boolean;
          waitlist_count: number;
          slug: string;
          description: string | null;
          image_path: string | null;
          low_stock_threshold: number;
          /** When stock last reached zero — the pivot for waitlist re-announcements. */
          last_sold_out_at: string | null;
          updated_at: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          sku: string;
          title: string;
          stock?: number;
          reserved?: number;
          price_cents?: number;
          published?: boolean;
          waitlist_open?: boolean;
          waitlist_count?: number;
          slug?: string;
          description?: string | null;
          image_path?: string | null;
          low_stock_threshold?: number;
          last_sold_out_at?: string | null;
          updated_at?: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          sku?: string;
          title?: string;
          stock?: number;
          reserved?: number;
          price_cents?: number;
          published?: boolean;
          waitlist_open?: boolean;
          waitlist_count?: number;
          slug?: string;
          description?: string | null;
          image_path?: string | null;
          low_stock_threshold?: number;
          last_sold_out_at?: string | null;
          updated_at?: string;
          created_at?: string;
        };
        Relationships: [];
      };
      admins: {
        Row: {
          id: string;
          email: string;
          display_name: string;
          role: Database["public"]["Enums"]["admin_role"];
          is_active: boolean;
          totp_secret_enc: string | null;
          totp_enabled: boolean;
          totp_key_version: string | null;
          last_login_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          email: string;
          display_name: string;
          role?: Database["public"]["Enums"]["admin_role"];
          is_active?: boolean;
          totp_secret_enc?: string | null;
          totp_enabled?: boolean;
          totp_key_version?: string | null;
          last_login_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          email?: string;
          display_name?: string;
          role?: Database["public"]["Enums"]["admin_role"];
          is_active?: boolean;
          totp_secret_enc?: string | null;
          totp_enabled?: boolean;
          totp_key_version?: string | null;
          last_login_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      admin_login_tokens: {
        Row: {
          id: string;
          admin_id: string;
          token_hash: string;
          kind: "magic_link";
          expires_at: string;
          consumed_at: string | null;
          ip_hash: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          admin_id: string;
          token_hash: string;
          kind?: "magic_link";
          expires_at: string;
          consumed_at?: string | null;
          ip_hash?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          admin_id?: string;
          token_hash?: string;
          kind?: "magic_link";
          expires_at?: string;
          consumed_at?: string | null;
          ip_hash?: string | null;
          created_at?: string;
        };
        Relationships: [];
      };
      audit_logs: {
        Row: {
          id: string;
          actor_admin_id: string | null;
          actor_email: string | null;
          action: string;
          entity_type: string;
          entity_id: string;
          entity_label: string | null;
          before: Json | null;
          after: Json | null;
          ip_hash: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          actor_admin_id?: string | null;
          actor_email?: string | null;
          action: string;
          entity_type: string;
          entity_id: string;
          entity_label?: string | null;
          before?: Json | null;
          after?: Json | null;
          ip_hash?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          actor_admin_id?: string | null;
          actor_email?: string | null;
          action?: string;
          entity_type?: string;
          entity_id?: string;
          entity_label?: string | null;
          before?: Json | null;
          after?: Json | null;
          ip_hash?: string | null;
          created_at?: string;
        };
        Relationships: [];
      };
      shop_settings: {
        Row: {
          id: number;
          production_days_min: number;
          production_days_max: number;
          partnership_response_hours: number;
          support_email: string;
          free_shipping_countries: string[];
          international_shipping_cents: number;
          updated_at: string;
        };
        Insert: {
          id?: number;
          production_days_min?: number;
          production_days_max?: number;
          partnership_response_hours?: number;
          support_email?: string;
          free_shipping_countries?: string[];
          international_shipping_cents?: number;
          updated_at?: string;
        };
        Update: {
          id?: number;
          production_days_min?: number;
          production_days_max?: number;
          partnership_response_hours?: number;
          support_email?: string;
          free_shipping_countries?: string[];
          international_shipping_cents?: number;
          updated_at?: string;
        };
        Relationships: [];
      };
      site_claims: {
        Row: {
          key: string;
          value: string;
          updated_at: string;
          updated_by: string | null;
        };
        Insert: {
          key: string;
          value: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Update: {
          key?: string;
          value?: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Relationships: [];
      };
      site_media_overrides: {
        Row: {
          key: string;
          url: string;
          storage_bucket: string | null;
          storage_path: string | null;
          alt: string | null;
          updated_at: string;
          updated_by: string | null;
        };
        Insert: {
          key: string;
          url: string;
          storage_bucket?: string | null;
          storage_path?: string | null;
          alt?: string | null;
          updated_at?: string;
          updated_by?: string | null;
        };
        Update: {
          key?: string;
          url?: string;
          storage_bucket?: string | null;
          storage_path?: string | null;
          alt?: string | null;
          updated_at?: string;
          updated_by?: string | null;
        };
        Relationships: [];
      };
      marquee_foil_tags: {
        Row: {
          /** Launch card id from `src/data/gallery.ts` ('001'…'042'). */
          card_id: string;
          finish: string;
          updated_at: string;
          updated_by: string | null;
        };
        Insert: {
          card_id: string;
          finish: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Update: {
          card_id?: string;
          finish?: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Relationships: [];
      };
      inventory_waitlist: {
        Row: {
          id: string;
          item_id: string;
          email: string;
          notified_at: string | null;
          /** `confirmation` | `back_in_stock` — what the last email about this row said. */
          notified_kind: string | null;
          /** Set when the address opted out of restock mail; such rows are skipped by the sweep. */
          unsubscribed_at: string | null;
          /** SHA-256 of the unsubscribe token carried by the waitlist emails. */
          unsubscribe_token_hash: string | null;
          /** Sealed copy of the same token, so a later email can reuse the link instead of rotating it. */
          unsubscribe_token_sealed: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          item_id: string;
          email: string;
          notified_at?: string | null;
          notified_kind?: string | null;
          unsubscribed_at?: string | null;
          unsubscribe_token_hash?: string | null;
          unsubscribe_token_sealed?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          item_id?: string;
          email?: string;
          notified_at?: string | null;
          notified_kind?: string | null;
          unsubscribed_at?: string | null;
          unsubscribe_token_hash?: string | null;
          unsubscribe_token_sealed?: string | null;
          created_at?: string;
        };
        Relationships: [];
      };
      inventory_reservations: {
        Row: {
          id: string;
          order_id: string | null;
          item_id: string;
          quantity: number;
          expires_at: string;
          released_at: string | null;
          created_at: string;
          /** Checkout attempt that owns this hold before an order exists (NULL once attached to an order). */
          session_key: string | null;
          /** Set when a paid order turned this hold into a stock movement. */
          committed_at: string | null;
        };
        Insert: {
          id?: string;
          order_id?: string | null;
          item_id: string;
          quantity: number;
          expires_at: string;
          released_at?: string | null;
          created_at?: string;
          session_key?: string | null;
          committed_at?: string | null;
        };
        Update: {
          id?: string;
          order_id?: string | null;
          item_id?: string;
          quantity?: number;
          expires_at?: string;
          released_at?: string | null;
          created_at?: string;
          session_key?: string | null;
          committed_at?: string | null;
        };
        Relationships: [];
      };
      email_outbox: {
        Row: {
          id: string;
          dedupe_key: string;
          to_email: string;
          reply_to: string | null;
          subject: string;
          html: string;
          text_body: string;
          headers: Json | null;
          kind: string;
          status: Database["public"]["Enums"]["email_outbox_status"];
          attempts: number;
          max_attempts: number;
          last_error: string | null;
          provider_id: string | null;
          next_attempt_at: string;
          /** Worker that currently holds this row, and when that lease expires. */
          claim_token: string | null;
          claim_expires_at: string | null;
          sent_at: string | null;
          order_id: string | null;
          /** Sealed value substituted into html/text_body at delivery (e.g. a live magic-link URL). */
          secret: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          dedupe_key: string;
          to_email: string;
          reply_to?: string | null;
          subject: string;
          html: string;
          text_body: string;
          headers?: Json | null;
          kind?: string;
          status?: Database["public"]["Enums"]["email_outbox_status"];
          attempts?: number;
          max_attempts?: number;
          last_error?: string | null;
          provider_id?: string | null;
          next_attempt_at?: string;
          claim_token?: string | null;
          claim_expires_at?: string | null;
          sent_at?: string | null;
          order_id?: string | null;
          secret?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          dedupe_key?: string;
          to_email?: string;
          reply_to?: string | null;
          subject?: string;
          html?: string;
          text_body?: string;
          headers?: Json | null;
          kind?: string;
          status?: Database["public"]["Enums"]["email_outbox_status"];
          attempts?: number;
          max_attempts?: number;
          last_error?: string | null;
          provider_id?: string | null;
          next_attempt_at?: string;
          claim_token?: string | null;
          claim_expires_at?: string | null;
          sent_at?: string | null;
          order_id?: string | null;
          secret?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      storage_deletions: {
        Row: {
          id: string;
          bucket: string;
          path: string;
          reason: string;
          order_id: string | null;
          attempts: number;
          last_error: string | null;
          next_attempt_at: string;
          deleted_at: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          bucket: string;
          path: string;
          reason: string;
          order_id?: string | null;
          attempts?: number;
          last_error?: string | null;
          next_attempt_at?: string;
          deleted_at?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          bucket?: string;
          path?: string;
          reason?: string;
          order_id?: string | null;
          attempts?: number;
          last_error?: string | null;
          next_attempt_at?: string;
          deleted_at?: string | null;
          created_at?: string;
        };
        Relationships: [];
      };
      checkout_carts: {
        Row: {
          id: string;
          attempt_key: string;
          fingerprint: string;
          stripe_session_id: string | null;
          return_token_hash: string;
          return_token_sealed: string | null;
          email: string;
          country: string;
          phone: string | null;
          reconciled_at: string | null;
          quoted_total_cents: number;
          cart: Json;
          inventory: Json;
          policy_version: string;
          consent: Json;
          expires_at: string;
          completed_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          attempt_key: string;
          fingerprint: string;
          stripe_session_id?: string | null;
          return_token_hash: string;
          return_token_sealed?: string | null;
          email: string;
          country: string;
          phone?: string | null;
          reconciled_at?: string | null;
          quoted_total_cents: number;
          cart: Json;
          inventory?: Json;
          policy_version: string;
          consent?: Json;
          expires_at: string;
          completed_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          attempt_key?: string;
          fingerprint?: string;
          stripe_session_id?: string | null;
          return_token_hash?: string;
          return_token_sealed?: string | null;
          email?: string;
          country?: string;
          phone?: string | null;
          reconciled_at?: string | null;
          quoted_total_cents?: number;
          cart?: Json;
          inventory?: Json;
          policy_version?: string;
          consent?: Json;
          expires_at?: string;
          completed_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      admin_sessions: {
        Row: {
          jti: string;
          admin_id: string;
          created_at: string;
          expires_at: string;
          revoked_at: string | null;
          revoked_reason: string | null;
          ip_hash: string | null;
          user_agent: string | null;
        };
        Insert: {
          jti: string;
          admin_id: string;
          created_at?: string;
          expires_at: string;
          revoked_at?: string | null;
          revoked_reason?: string | null;
          ip_hash?: string | null;
          user_agent?: string | null;
        };
        Update: {
          jti?: string;
          admin_id?: string;
          created_at?: string;
          expires_at?: string;
          revoked_at?: string | null;
          revoked_reason?: string | null;
          ip_hash?: string | null;
          user_agent?: string | null;
        };
        Relationships: [];
      };
      admin_totp_used: {
        Row: { admin_id: string; time_step: number; used_at: string };
        Insert: { admin_id: string; time_step: number; used_at?: string };
        Update: { admin_id?: string; time_step?: number; used_at?: string };
        Relationships: [];
      };
      signed_uploads: {
        Row: { bucket: string; path: string; created_at: string; registered_at: string | null; swept_at: string | null };
        Insert: { bucket: string; path: string; created_at?: string; registered_at?: string | null; swept_at?: string | null };
        Update: { bucket?: string; path?: string; created_at?: string; registered_at?: string | null; swept_at?: string | null };
        Relationships: [];
      };
      stripe_webhook_events: {
        Row: {
          id: string;
          type: string;
          api_version: string | null;
          status: "processing" | "done" | "failed";
          attempts: number;
          last_error: string | null;
          object_id: string | null;
          received_at: string;
          processed_at: string | null;
        };
        Insert: {
          id: string;
          type: string;
          api_version?: string | null;
          status?: "processing" | "done" | "failed";
          attempts?: number;
          last_error?: string | null;
          object_id?: string | null;
          received_at?: string;
          processed_at?: string | null;
        };
        Update: {
          id?: string;
          type?: string;
          api_version?: string | null;
          status?: "processing" | "done" | "failed";
          attempts?: number;
          last_error?: string | null;
          object_id?: string | null;
          received_at?: string;
          processed_at?: string | null;
        };
        Relationships: [];
      };
      shippo_webhook_events: {
        Row: { id: string; event: string; received_at: string };
        Insert: { id: string; event: string; received_at?: string };
        Update: { id?: string; event?: string; received_at?: string };
        Relationships: [];
      };
    };
    Views: Record<never, never>;
    Functions: {
      create_order_from_payment: { Args: { p_payload: Json }; Returns: Json };
      reserve_inventory_item: { Args: { p_item_id: string; p_quantity: number }; Returns: boolean };
      commit_order_inventory: { Args: { p_order_id: string }; Returns: undefined };
      release_order_inventory: { Args: { p_order_id: string }; Returns: undefined };
      claim_stripe_event: {
        Args: { p_event_id: string; p_type: string; p_api_version?: string | null; p_object_id?: string | null };
        Returns: boolean;
      };
      finish_stripe_event: {
        Args: { p_event_id: string; p_ok: boolean; p_error?: string | null };
        Returns: undefined;
      };
      /** `p_amount_cents` is the CUMULATIVE amount refunded on the charge, as Stripe reports it. */
      record_order_refund: { Args: { p_order_id: string; p_amount_cents: number }; Returns: Database["public"]["Tables"]["orders"]["Row"] };
      /** All-or-nothing hold for one attempt. Returns { held, failed_item_id, reason }; nothing is held when held is false. */
      reserve_inventory_for_cart: {
        Args: { p_session_key: string; p_items: Json; p_ttl_minutes?: number };
        Returns: Json;
      };
      /** Gives back the units one failed payment-time reservation took. */
      release_reserved_units: { Args: { p_item_id: string; p_quantity: number }; Returns: boolean };
      attach_inventory_holds_to_order: { Args: { p_session_key: string; p_order_id: string }; Returns: number };
      release_inventory_holds_for_session: { Args: { p_session_key: string; p_item_id?: string | null }; Returns: number };
      release_expired_inventory_holds: { Args: { p_item_id?: string | null; p_limit?: number }; Returns: number };
      claim_due_emails: { Args: { p_limit?: number; p_lease_seconds?: number }; Returns: Database["public"]["Tables"]["email_outbox"]["Row"][] };
      claim_admin_totp_step: { Args: { p_admin_id: string; p_time_step: number }; Returns: boolean };
      /** Atomic artwork claim. Returns 'reserved' | 'held' | 'attached' | 'missing'. */
      reserve_artwork_for_session: {
        Args: { p_artwork_id: string; p_session_key: string; p_ttl_minutes?: number };
        Returns: string;
      };
    };
    Enums: {
      order_status: "received" | "in_design" | "in_production" | "shipped" | "delivered" | "cancelled";
      payment_status: "paid" | "refunded" | "partially_refunded" | "failed";
      event_source: "system" | "admin" | "carrier" | "stripe";
      artwork_source: "upload" | "nft";
      artwork_status: "pending" | "attached" | "orphaned";
      inquiry_status: "new" | "contacted" | "quoted" | "won" | "lost";
      subscriber_status: "pending" | "confirmed" | "unsubscribed";
      message_status: "new" | "read" | "answered" | "archived";
      admin_role: "owner" | "staff";
      email_outbox_status: "pending" | "sent" | "failed" | "skipped";
    };
    CompositeTypes: Record<never, never>;
  };
}

export type Tables<T extends keyof Database["public"]["Tables"]> = Database["public"]["Tables"][T]["Row"];
export type OrderRow = Tables<"orders">;
export type OrderItemRow = Tables<"order_items">;
export type OrderEventRow = Tables<"order_events">;
export type ArtworkRow = Tables<"artwork_assets">;
/** Alias kept for readability at call sites that talk about the asset row rather than its content. */
export type ArtworkAssetRow = ArtworkRow;
export type SiteClaimRow = Tables<"site_claims">;
export type SiteMediaOverrideRow = Tables<"site_media_overrides">;
export type MarqueeFoilTagRow = Tables<"marquee_foil_tags">;
export type InquiryRow = Tables<"partnership_inquiries">;
export type SubscriberRow = Tables<"email_subscribers">;
export type ContactMessageRow = Tables<"contact_messages">;
export type GalleryItemRow = Tables<"gallery_items">;
export type InventoryItemRow = Tables<"inventory_items">;
export type InventoryWaitlistRow = Tables<"inventory_waitlist">;
export type InventoryReservationRow = Tables<"inventory_reservations">;
export type EmailOutboxRow = Tables<"email_outbox">;
export type StorageDeletionRow = Tables<"storage_deletions">;
export type AdminRow = Tables<"admins">;
export type AuditLogRow = Tables<"audit_logs">;
export type ShopSettingsRow = Tables<"shop_settings">;
export type CheckoutCartRow = Tables<"checkout_carts">;
export type AdminSessionRow = Tables<"admin_sessions">;
export type SignedUploadRow = Tables<"signed_uploads">;

export type OrderStatus = Database["public"]["Enums"]["order_status"];
export type PaymentStatus = Database["public"]["Enums"]["payment_status"];
export type EventSource = Database["public"]["Enums"]["event_source"];
export type InquiryStatus = Database["public"]["Enums"]["inquiry_status"];
export type SubscriberStatus = Database["public"]["Enums"]["subscriber_status"];
export type MessageStatus = Database["public"]["Enums"]["message_status"];
export type AdminRole = Database["public"]["Enums"]["admin_role"];
export type EmailOutboxStatus = Database["public"]["Enums"]["email_outbox_status"];

/** Shape stored in `orders.ship_to` (JSONB). */
export interface ShipAddress {
  name: string;
  line1: string;
  line2: string | null;
  city: string;
  state: string | null;
  postal: string;
  country: string;
  phone: string | null;
}

/** Shape stored in `orders.consent` (JSONB). */
export interface ConsentRecord {
  terms: true;
  ip: true;
  refundPolicy: true;
  acceptedAt: string;
  policyVersion: string;
  ipHash: string | null;
}

/** Shape stored in `order_items.artwork` (JSONB snapshot at order time). */
export interface ArtworkSnapshot {
  id: string;
  name: string;
  collection: string | null;
  tokenId: string | null;
  contract: string | null;
  /** Chain the token was read from (NFT artworks only), e.g. 'ethereum' | 'base'. */
  chain: string | null;
  /** When the token metadata was read (ISO 8601) — the provenance timestamp. */
  lookedUpAt: string | null;
  /** Measured pixel dimensions of the stored image. */
  width: number | null;
  height: number | null;
  storageBucket: string;
  storagePath: string;
  sourceKind: "upload" | "nft";
}
